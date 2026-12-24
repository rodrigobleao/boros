import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HandClock, handClock } from "@boros/application/testing";
import { afterEach, beforeEach } from "vitest";
import { DEFAULT_LISTEN } from "../serve.ts";
import { type Machine, SERVICE_LABEL, type ServiceSettings, service } from "../service.ts";

export const UID = 501;

/** Where the clock of the bench starts: an instant of 2026, so that the troubles kept at it read as a date of now. */
export const BENCH_START_MS = 1_790_000_000_000;

export type Answer = { readonly code: number; readonly out?: string; readonly err?: string };

/** One answer for every call of a verb, or one per call, the last repeating once the list runs out. */
export type Answers = Readonly<Record<string, Answer | readonly Answer[]>>;

/** What the fake says to `print` when a test gives no answer: launchd does not know the agent, so a plain install does not wait. */
const UNKNOWN_TO_LAUNCHD: Answer = { code: 113 };

/** What the fake ps says when a test gives no answer: a process that has run for a few minutes, right-aligned as ps prints it. */
export const RUNNING_PROCESS: Answer = { code: 0, out: "      05:07\n" };

function reply({ code, out = "", err = "" }: Answer): string {
  return `printf '%s' '${out}'; printf '%s' '${err}' >&2; exit ${code}`;
}

/** A branch of the fake for one verb: it counts the calls of the verb in a file and answers the answer of that call. */
function branch(folder: string, verb: string, answer: Answer | readonly Answer[]): string {
  const list = Array.isArray(answer) ? answer : [answer];
  const count = join(folder, `count-${verb}`);
  const numbered = list.slice(0, -1).map((one, index) => `    ${index + 1}) ${reply(one)};;`);
  const last = list.at(-1);
  return [
    `  ${verb})`,
    `    n=$(( $(cat "${count}" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${count}"`,
    '    case "$n" in',
    ...numbered,
    ...(last === undefined ? [] : [`    *) ${reply(last)};;`]),
    "    esac;;",
  ].join("\n");
}

/** A temporary home, a fake launchctl that records its calls and answers as told, and what a command said. */
export type ServiceBench = {
  folder: string;
  home: string;
  said: string[];
  complained: string[];
  /** Every pause the command asked the machine for, in milliseconds. */
  paused: number[];
  calls(): string[];
  /** What the fake ps answers in the next runs. */
  ps: Answer;
  /** The arguments of every call of the fake ps. */
  psCalls(): string[];
  agent(): string;
  /** The machine of the bench, with a launchctl that answers as told: for what reads the service without being a command of it. */
  machine(answers?: Answers, platform?: string, path?: string | null): Machine;
  run(
    action: string | undefined,
    settings?: Partial<ServiceSettings>,
    answers?: Answers,
    platform?: string,
    path?: string | null,
  ): number;
  /** The time of the machine, which a test moves by hand. */
  clock: HandClock;
  /** Writes a project file in the temporary folder and answers its path. */
  project(name: string, repository?: string): string;
};

function linesOf(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

export function serviceBench(): ServiceBench {
  const bench: ServiceBench = {
    folder: "",
    home: "",
    said: [],
    complained: [],
    paused: [],
    calls: () => linesOf(join(bench.folder, "calls.log")),
    ps: RUNNING_PROCESS,
    clock: handClock(),
    psCalls: () => linesOf(join(bench.folder, "ps.log")),
    agent: () => join(bench.home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`),
    project(name, repository = join(bench.folder, "repository.git")) {
      const file = join(bench.folder, name);
      writeFileSync(file, JSON.stringify({ repository }));
      return file;
    },
    machine(answers = {}, platform = "darwin", path = "/usr/bin:/bin") {
      const given = Object.entries({ print: UNKNOWN_TO_LAUNCHD, ...answers });
      // Each run counts from its first call, since the answers are given per run.
      for (const [verb] of given) rmSync(join(bench.folder, `count-${verb}`), { force: true });
      const cases = given.map(([verb, answer]) => branch(bench.folder, verb, answer));
      const program = join(bench.folder, "fake-launchctl");
      const log = join(bench.folder, "calls.log");
      writeFileSync(
        program,
        `#!/bin/sh\necho "$*" >> "${log}"\ncase "$1" in\n${cases.join("\n")}\nesac\nexit 0\n`,
      );
      chmodSync(program, 0o755);
      const ps = join(bench.folder, "fake-ps");
      writeFileSync(ps, `#!/bin/sh\necho "$*" >> "${join(bench.folder, "ps.log")}"\n${reply(bench.ps)}\n`);
      chmodSync(ps, 0o755);
      return {
        platform,
        home: bench.home,
        uid: UID,
        program,
        ps,
        execPath: "/opt/node/bin/node",
        execArgv: ["--disable-warning=ExperimentalWarning"],
        path: path ?? undefined,
        say: (line) => bench.said.push(line),
        complain: (line) => bench.complained.push(line),
        pause: (ms) => bench.paused.push(ms),
        clock: bench.clock,
      };
    },
    run(action, settings = {}, answers = {}, platform = "darwin", path = "/usr/bin:/bin") {
      return service(
        action,
        {
          dataDir: join(bench.folder, "data"),
          projectFiles: [join(bench.folder, "project.json")],
          policyFile: undefined,
          listen: DEFAULT_LISTEN,
          ...settings,
        },
        bench.machine(answers, platform, path),
      );
    },
  };
  beforeEach(() => {
    bench.folder = mkdtempSync(join(tmpdir(), "boros-service-"));
    bench.home = join(bench.folder, "home");
    mkdirSync(bench.home);
    bench.said = [];
    bench.complained = [];
    bench.paused = [];
    bench.ps = RUNNING_PROCESS;
    bench.clock = handClock(BENCH_START_MS);
    bench.project("project.json");
  });
  afterEach(() => rmSync(bench.folder, { recursive: true, force: true }));
  return bench;
}
