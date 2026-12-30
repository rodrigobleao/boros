import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { GateRequest, Isolation } from "@boros/application";
import type { ExecSpec, ExecWrapper, HeldCommand } from "@boros/jobs";
import { z } from "zod";
import { HeldPaths, type KnownBeforeAnyCommand, type PathsOfJob } from "./held-paths.ts";

/** The files a sandboxed command keeps in the folder of its job. */
const SETTINGS_FILE = "sandbox.json";
const TEMP_FOLDER = "tmp";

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

// why: the runtime ends with 0 for a command ended by SIGTERM or SIGINT and with 1 for any other signal, so a shell stays to give it 128 plus the number; held by "are given to the runtime as an exit code, whatever the signal"
function keepSignalAsExitCode(command: string): string {
  return `{ ${command} 2>&3 3>&-; exit; } 3>&2 2>/dev/null`;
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
  known: KnownBeforeAnyCommand = {},
): (round: RoundToHold) => ExecWrapper {
  const paths = new HeldPaths(isolation, home, known);
  return (round: RoundToHold) => sandboxForRound(isolation, paths, platform, round);
}

function settingsOfRuntime(
  isolation: Isolation,
  paths: HeldPaths,
  platform: NodeJS.Platform,
  job: PathsOfJob,
) {
  const { denyRead, ...filesystem } = paths.openPathsForJob(job);
  // why: bubblewrap mounts a folder opened to read above a writable one inside it, and binds the writable one again only over a denial of its own; held by "denies the temporary folder on Linux, and there only, so that it is bound to write above the folder of the job"
  const boundAgainAboveItsJob = platform === "linux" ? [job.temp] : [];
  return {
    filesystem: { denyRead: [...denyRead, ...boundAgainAboveItsJob], ...filesystem },
    network: {
      allowedDomains: [...isolation.allowedDomains],
      deniedDomains: [],
      ...(isolation.localPorts ? { allowLocalBinding: true } : {}),
    },
  };
}

function sandboxForRound(
  isolation: Isolation,
  paths: HeldPaths,
  platform: NodeJS.Platform,
  { patch, repository }: RoundToHold,
): ExecWrapper {
  const cli = runtimeCli();
  return (spec: ExecSpec, dir: string): HeldCommand => {
    const temp = join(dir, TEMP_FOLDER);
    const settings = join(dir, SETTINGS_FILE);
    const job = { workspace: spec.cwd, dir, temp, repository, patch };
    // The runtime takes one string and gives it to a shell, so every word is quoted here. It also
    // points the temporary folder at one of its own: the command gets the one it may write.
    const command = [ENV_PROGRAM, `TMPDIR=${temp}`, spec.program, ...spec.args].map(quoted).join(" ");
    return {
      ...spec,
      env: { PATH: SYSTEM_PATH, ...spec.env },
      program: process.execPath,
      args: [cli, "--settings", settings, "-c", keepSignalAsExitCode(command)],
      // why: a command that ended may have left a link in the place of a folder that it could write, and one that is asked for again only gives its answer; held by "leaves the disk as it is until the command is about to start"
      makeFolderReady: () =>
        writeFileSync(settings, JSON.stringify(settingsOfRuntime(isolation, paths, platform, job))),
    };
  };
}
