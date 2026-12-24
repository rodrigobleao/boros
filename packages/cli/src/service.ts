import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { saidBy } from "@boros/application";
import { z } from "zod";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, USAGE } from "./constants.ts";
import { makeDataFolder } from "./folders.ts";
import { addressOf, DEFAULT_LISTEN } from "./serve.ts";
import { listenAddressOf, logFileOf, propertyList, variablesOf } from "./service-plist.ts";
import { uptimeLine } from "./service-uptime.ts";

/** The program that talks to launchd. It is named here and nowhere else, so that a test can put another in its place. */
export const LAUNCHCTL = "/bin/launchctl";

/** The program that says how long a process has run, as the system that started it counts. Named here for the same reason. */
export const PS = "/bin/ps";

/** The one service of boros: its name for launchd, and the name of its file. */
export const SERVICE_LABEL = "dev.boros.serve";

/** What the service prints, in the data folder, where the owner looks when it does not work. */
export const SERVICE_LOG_FILE = "service.log";

/** The only system whose service manager boros knows. */
export const SUPPORTED_PLATFORM = "darwin";

/** Where launchd looks for the agents of the signed-in user, under the home folder. */
const AGENTS_FOLDER = ["Library", "LaunchAgents"] as const;

/** What launchctl answers when asked to unload an agent that is not loaded: no such process, and no such service. */
const NOT_LOADED_STATUSES: readonly (number | null)[] = [3, 113];

/** How long install waits for launchd to forget the old agent: a reinstall that launchd refused worked a few seconds later. */
export const OLD_AGENT_WAIT_MS = 5_000;

/** The pause between two questions to launchd, and between two tries of loading: often enough not to wait long for nothing. */
export const SERVICE_PAUSE_MS = 250;

/** How many times install tries to load the agent before it says it failed: launchd that is still ending the old one takes a few. */
export const LOAD_TRIES = 3;

/** The bin of this copy of boros, found from this file, because the service does not start where the owner is. */
const BOROS_BIN = fileURLToPath(new URL("../bin/boros.mjs", import.meta.url));

/**
 * The flags that the service starts node with, the same as in the first line of the bin. The service runs at
 * every sign-in, so a flag of the session that installs it, such as one that opens a debugger, is never copied.
 */
const SERVICE_NODE_FLAGS: readonly string[] = ["--disable-warning=ExperimentalWarning"];

/** Everything that ties the service to this machine. A test gives its own. */
export type Machine = {
  readonly platform: string;
  readonly home: string;
  readonly uid: number;
  readonly program: string;
  /** The program that answers for how long a process has run. */
  readonly ps: string;
  readonly execPath: string;
  readonly path: string | undefined;
  readonly say: (line: string) => void;
  readonly complain: (line: string) => void;
  /** Blocks for that many milliseconds. The command stays synchronous, and a test does not sleep. */
  readonly pause: (ms: number) => void;
};

/** What the owner gave on the command line. */
export type ServiceSettings = {
  readonly dataDir: string;
  readonly projectFiles: readonly string[];
  readonly policyFile: string | undefined;
  readonly listen: string;
};

/** The machine boros runs on, as the process sees it. */
export function thisMachine(): Machine {
  return {
    platform: process.platform,
    home: homedir(),
    // unobservable: fence: only a system without user ids (Windows) lacks getuid, and the platform check refuses it before the id is read.
    uid: process.getuid?.() ?? -1,
    program: LAUNCHCTL,
    ps: PS,
    execPath: process.execPath,
    path: process.env["PATH"],
    say: (line) => process.stdout.write(`${line}\n`),
    complain: (line) => process.stderr.write(`${line}\n`),
    pause: (ms) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, ms);
    },
  };
}

type Run = { readonly status: number | null; readonly output: string; readonly error: string };

function launchctl(machine: Machine, args: readonly string[]): Run {
  const done = spawnSync(machine.program, [...args], { encoding: "utf8" });
  return { status: done.status, output: done.stdout ?? "", error: done.stderr ?? "" };
}

function agentFile(machine: Machine): string {
  return join(machine.home, ...AGENTS_FOLDER, `${SERVICE_LABEL}.plist`);
}

function target(machine: Machine): string {
  return `gui/${machine.uid}/${SERVICE_LABEL}`;
}

/** Asks launchd to unload the agent, and answers what it said. */
function unload(machine: Machine): Run {
  return launchctl(machine, ["bootout", target(machine)]);
}

/** Whether launchd refused to unload. An agent that was not loaded is what a first install and a second removal find. */
function refused(unloaded: Run): boolean {
  return unloaded.status !== 0 && !NOT_LOADED_STATUSES.includes(unloaded.status);
}

/** Waits, up to a limit, until launchd no longer knows the agent it was told to unload: it may still be ending it, and then it refuses the new one. */
function waitUntilForgotten(machine: Machine): void {
  let waited = 0;
  while (launchctl(machine, ["print", target(machine)]).status === 0 && waited < OLD_AGENT_WAIT_MS) {
    machine.pause(SERVICE_PAUSE_MS);
    waited += SERVICE_PAUSE_MS;
  }
}

/** Loads the agent, trying again a few times: the run of the last try when every one failed, or undefined. */
function load(machine: Machine, file: string): Run | undefined {
  const bootstrap = ["bootstrap", `gui/${machine.uid}`, file];
  let loaded = launchctl(machine, bootstrap);
  for (let tries = 1; loaded.status !== 0 && tries < LOAD_TRIES; tries += 1) {
    machine.pause(SERVICE_PAUSE_MS);
    loaded = launchctl(machine, bootstrap);
  }
  return loaded.status === 0 ? undefined : loaded;
}

function fail(machine: Machine, what: string, run: Run): number {
  machine.complain(`boros: ${what}: ${run.error.trim() || `launchctl ended with ${run.status}`}`);
  return EXIT_FAILED;
}

function serveArguments(settings: ServiceSettings): string[] {
  return [
    "serve",
    "--data",
    resolve(settings.dataDir),
    ...(settings.policyFile === undefined ? [] : ["--policy", resolve(settings.policyFile)]),
    ...settings.projectFiles.flatMap((file) => ["--project", resolve(file)]),
    "--listen",
    settings.listen,
  ];
}

const RepositorySchema = z.object({ repository: z.string() });

/** What is wrong with a project file for a service, or undefined. The service starts in the data folder, so a relative repository would point somewhere else than it does for the owner. */
function problemWith(file: string): string | undefined {
  let written: unknown;
  try {
    // unobservable: encoding: JSON.parse turns a Buffer into the same text, so "utf8" changes nothing here.
    written = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return `cannot read the project file ${file}: ${String(error)}`;
  }
  const found = RepositorySchema.safeParse(written);
  if (!found.success) return `the project file ${file} names no repository`;
  return isAbsolute(found.data.repository)
    ? undefined
    : `the repository of ${file} is a relative path, and the service does not start where you are: write it as an absolute path`;
}

/** Says how boros is used: the action does not exist, or the project it needs was left out. */
function misused(machine: Machine): number {
  machine.complain(USAGE.trimEnd());
  return EXIT_USAGE;
}

/** Why boros could not listen on the address given, or undefined. */
export function problemWithAddress(listen: string): string | undefined {
  try {
    addressOf(listen);
    return undefined;
  } catch (error) {
    return saidBy(error);
  }
}

function install(machine: Machine, settings: ServiceSettings): number {
  if (settings.projectFiles.length === 0) return misused(machine);
  const addressProblem = problemWithAddress(settings.listen);
  if (addressProblem) {
    machine.complain(`boros: ${addressProblem}`);
    return EXIT_FAILED;
  }
  for (const projectFile of settings.projectFiles) {
    const problem = problemWith(resolve(projectFile));
    if (problem) {
      machine.complain(`boros: ${problem}`);
      return EXIT_FAILED;
    }
  }
  const dataDir = resolve(settings.dataDir);
  const file = agentFile(machine);
  makeDataFolder(dataDir);
  mkdirSync(join(machine.home, ...AGENTS_FOLDER), { recursive: true });
  writeFileSync(
    file,
    propertyList({
      label: SERVICE_LABEL,
      arguments: [machine.execPath, ...SERVICE_NODE_FLAGS, BOROS_BIN, ...serveArguments(settings)],
      path: machine.path,
      workingDirectory: dataDir,
      logFile: join(dataDir, SERVICE_LOG_FILE),
    }),
  );
  const unloaded = unload(machine);
  if (refused(unloaded)) return fail(machine, "could not unload the service", unloaded);
  // Only an agent that was there can still be ending.
  if (unloaded.status === 0) waitUntilForgotten(machine);
  const failedToLoad = load(machine, file);
  if (failedToLoad) return fail(machine, "could not load the service", failedToLoad);
  machine.say(`the service is installed: ${file}`);
  return EXIT_OK;
}

function remove(machine: Machine): number {
  const file = agentFile(machine);
  const unloaded = unload(machine);
  if (refused(unloaded)) return fail(machine, "could not unload the service", unloaded);
  const was = existsSync(file);
  rmSync(file, { force: true });
  machine.say(was ? "the service is removed" : "there was nothing to remove");
  return EXIT_OK;
}

/**
 * How the service is: its file is not there, or it is there and launchd does not run it, or launchd
 * runs it, as the process it names when it says.
 */
export type ServiceState =
  | { readonly status: "absent" }
  | { readonly status: "stopped" }
  | { readonly status: "running"; readonly pid: string | undefined };

/** How the service is, as its file and launchd say it. It only reads. */
export function stateOf(machine: Machine): ServiceState {
  if (!existsSync(agentFile(machine))) return { status: "absent" };
  const printed = launchctl(machine, ["print", target(machine)]);
  if (printed.status !== 0 || !/\bstate = running\b/.test(printed.output)) return { status: "stopped" };
  return { status: "running", pid: /\bpid = (\d+)/.exec(printed.output)?.[1] };
}

/** What the file of the service says: the names of the variables it is started with, and the address it listens on. */
export type Agent = {
  readonly file: string;
  readonly variables: readonly string[];
  /** The default when the file names no address, as `serve` takes it. Undefined only when there is no file. */
  readonly listen: string | undefined;
};

/** The file of the service, and what it says: no variable and no address when there is no file. It only reads. */
export function agentOf(machine: Machine): Agent {
  const file = agentFile(machine);
  if (!existsSync(file)) return { file, variables: [], listen: undefined };
  // unobservable: encoding: a Buffer is turned into the same text when the pattern reads it, so "utf8" changes nothing here.
  const list = readFileSync(file, "utf8");
  return { file, variables: variablesOf(list), listen: listenAddressOf(list) ?? DEFAULT_LISTEN };
}

function status(machine: Machine): number {
  const file = agentFile(machine);
  const state = stateOf(machine);
  if (state.status === "absent") {
    machine.say("the service is not installed");
    return EXIT_OK;
  }
  if (state.status === "stopped") {
    machine.say("the service is installed and not running");
    return EXIT_OK;
  }
  machine.say("the service is installed and running");
  if (state.pid !== undefined) {
    machine.say(`pid: ${state.pid}`);
    const uptime = uptimeLine(machine.ps, state.pid);
    if (uptime !== undefined) machine.say(uptime);
  }
  // unobservable: encoding: a Buffer is turned into the same text when the pattern reads it, so "utf8" changes nothing here.
  const log = logFileOf(readFileSync(file, "utf8"));
  if (log !== undefined) machine.say(`log: ${log}`);
  return EXIT_OK;
}

/** `boros service <install|remove|status>`: the exit code of the command. */
export function service(action: string | undefined, settings: ServiceSettings, machine: Machine): number {
  if (action !== "install" && action !== "remove" && action !== "status") return misused(machine);
  if (machine.platform !== SUPPORTED_PLATFORM) {
    machine.complain(`boros does not know how to run a service on ${machine.platform}`);
    return EXIT_FAILED;
  }
  if (action === "install") return install(machine, settings);
  return action === "remove" ? remove(machine) : status(machine);
}
