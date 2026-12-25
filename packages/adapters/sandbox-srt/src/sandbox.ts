import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import type { GateRequest, Isolation } from "@boros/application";
import { type ExecSpec, type ExecWrapper, runCommand } from "@boros/jobs";
import { z } from "zod";

/** The files a sandboxed command keeps in the folder of its job. */
const SETTINGS_FILE = "sandbox.json";
const TEMP_FOLDER = "tmp";

/** The file that ties a workspace to its repository. No command of a gate may write it. */
const WORKSPACE_LINK = ".git";

/** The program that sets a variable for one command. It is named by its path, so no search path is needed. */
const ENV_PROGRAM = "/usr/bin/env";

/**
 * Where the runtime looks for its shell when the command was given no search path of its own. These
 * are the folders every system has.
 */
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

const PackageSchema = z.object({ bin: z.object({ srt: z.string().min(1) }) });

/** Where the command line of the Sandbox Runtime is, as its own package says. */
function runtimeCli(): string {
  const manifest = createRequire(import.meta.url).resolve("@anthropic-ai/sandbox-runtime/package.json");
  const { bin } = PackageSchema.parse(JSON.parse(readFileSync(manifest, "utf8")));
  return join(dirname(manifest), bin.srt);
}

/** A word of a command as a shell reads it back unchanged, whatever it holds. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** A sandbox matches the real path of a folder, so a path through a link is given both ways. */
function bothNames(path: string): string[] {
  try {
    const real = realpathSync(path);
    return real === path ? [path] : [path, real];
  } catch {
    return [path];
  }
}

function liesInFolder(path: string, folder: string): boolean {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`);
}

function readableOutsideDenied(paths: readonly string[], denied: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const names = bothNames(path);
    const opensDenied = names.some((name) => denied.some((folder) => liesInFolder(name, folder)));
    return opensDenied ? [] : names;
  });
}

export type RoundToHold = Pick<GateRequest, "patch" | "repository">;

/**
 * Holds a command in the sandbox of the Anthropic Sandbox Runtime, the one Claude Code uses for the
 * shell of an agent. The command writes only in its working folder, in a temporary folder of its
 * own and where the isolation adds, reads nothing the isolation denies, and reaches only the hosts
 * the isolation allows.
 */
export function sandboxFor(
  isolation: Isolation,
  home: string,
  platform: NodeJS.Platform = process.platform,
): (round: RoundToHold) => ExecWrapper {
  return (round: RoundToHold) => sandboxForRound(isolation, home, platform, round);
}

function sandboxForRound(
  isolation: Isolation,
  home: string,
  platform: NodeJS.Platform,
  round: RoundToHold,
): ExecWrapper {
  const cli = runtimeCli();
  const denied = isolation.deniedReadPaths.flatMap(bothNames);
  return (spec: ExecSpec, dir: string): ExecSpec => {
    const temp = join(dir, TEMP_FOLDER);
    mkdirSync(temp, { recursive: true });
    const settings = join(dir, SETTINGS_FILE);
    const patch = round.patch === undefined ? [] : [round.patch];
    const writable = [spec.cwd, temp, ...isolation.writablePaths].flatMap(bothNames);
    // why: bubblewrap mounts a folder opened to read above a writable one inside it, and binds the writable one again only over a denial of its own; held by "denies the temporary folder on Linux, and there only, so that it is bound to write above the folder of the job"
    const boundAgainAboveItsJob = platform === "linux" ? [temp] : [];
    const { repository } = round;
    const opened = [
      spec.cwd,
      dir,
      repository,
      ...isolation.readablePaths,
      ...isolation.writablePaths,
      ...patch,
    ];
    const unwritable = [join(spec.cwd, WORKSPACE_LINK), repository, ...patch, ...isolation.protectedPaths];
    writeFileSync(
      settings,
      JSON.stringify({
        filesystem: {
          denyRead: [...bothNames(home), ...denied, ...boundAgainAboveItsJob],
          allowRead: readableOutsideDenied(opened, denied),
          allowWrite: writable,
          denyWrite: unwritable.flatMap(bothNames),
        },
        network: {
          allowedDomains: [...isolation.allowedDomains],
          deniedDomains: [],
          ...(isolation.localPorts ? { allowLocalBinding: true } : {}),
        },
      }),
    );
    // The runtime takes one string and gives it to a shell, so every word is quoted here. It also
    // points the temporary folder at one of its own: the command gets the one it may write.
    const command = [ENV_PROGRAM, `TMPDIR=${temp}`, spec.program, ...spec.args].map(quoted).join(" ");
    return {
      ...spec,
      env: { PATH: SYSTEM_PATH, ...spec.env },
      program: process.execPath,
      args: [cli, "--settings", settings, "-c", command],
    };
  };
}

/** A command that does nothing, to see whether the sandbox can hold a command at all. */
const NOTHING = ["-e", "0"];
const PROBE_TIMEOUT_MS = 30_000;

/**
 * Whether this machine can hold a command in the sandbox. It needs what the system offers for that,
 * which a machine may lack. `scratch` is a folder the probe may use and leave behind.
 */
export async function sandboxWorks(scratch: string, isolation: Isolation): Promise<boolean> {
  const spec = {
    program: process.execPath,
    args: NOTHING,
    cwd: scratch,
    env: {},
    timeoutMs: PROBE_TIMEOUT_MS,
  };
  mkdirSync(scratch, { recursive: true });
  const hold = sandboxFor(isolation, scratch)({ repository: join(scratch, WORKSPACE_LINK) });
  const result = await runCommand(scratch, hold(spec, scratch));
  return result?.exitCode === 0;
}
