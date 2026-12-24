import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Isolation } from "@boros/application";
import { type ExecSpec, type ExecWrapper, runCommand } from "@boros/jobs";
import { z } from "zod";

const SANDBOX_SETTINGS_FILE_OF_JOB = "sandbox.json";
const TEMPORARY_FOLDER_OF_JOB = "tmp";

const FILE_TYING_WORKSPACE_TO_REPOSITORY = ".git";

const PATH_OF_PROGRAM_SETTING_VARIABLE = "/usr/bin/env";

const SEARCH_PATH_OF_EVERY_SYSTEM = "/usr/bin:/bin:/usr/sbin:/sbin";

const PackageSchema = z.object({ bin: z.object({ srt: z.string().min(1) }) });

function pathOfSandboxRuntimeCommandLine(): string {
  const manifest = createRequire(import.meta.url).resolve("@anthropic-ai/sandbox-runtime/package.json");
  const { bin } = PackageSchema.parse(JSON.parse(readFileSync(manifest, "utf8")));
  return join(dirname(manifest), bin.srt);
}

function quoteWordForShell(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

function pathAsGivenAndAsResolved(path: string): string[] {
  try {
    const real = realpathSync(path);
    return real === path ? [path] : [path, real];
  } catch {
    return [path];
  }
}

export function holdCommandsInSandbox(isolation: Isolation): ExecWrapper {
  const cli = pathOfSandboxRuntimeCommandLine();
  return (spec: ExecSpec, dir: string): ExecSpec => {
    const temp = join(dir, TEMPORARY_FOLDER_OF_JOB);
    mkdirSync(temp, { recursive: true });
    const settings = join(dir, SANDBOX_SETTINGS_FILE_OF_JOB);
    const writable = [spec.cwd, temp, ...isolation.writablePaths].flatMap(pathAsGivenAndAsResolved);
    writeFileSync(
      settings,
      JSON.stringify({
        filesystem: {
          denyRead: isolation.deniedReadPaths.flatMap(pathAsGivenAndAsResolved),
          allowWrite: writable,
          denyWrite: [
            join(spec.cwd, FILE_TYING_WORKSPACE_TO_REPOSITORY),
            ...isolation.protectedPaths,
          ].flatMap(pathAsGivenAndAsResolved),
        },
        network: {
          allowedDomains: [...isolation.allowedDomains],
          deniedDomains: [],
          ...(isolation.localPorts ? { allowLocalBinding: true } : {}),
        },
      }),
    );
    const command = [PATH_OF_PROGRAM_SETTING_VARIABLE, `TMPDIR=${temp}`, spec.program, ...spec.args]
      .map(quoteWordForShell)
      .join(" ");
    return {
      ...spec,
      env: { PATH: SEARCH_PATH_OF_EVERY_SYSTEM, ...spec.env },
      program: process.execPath,
      args: [cli, "--settings", settings, "-c", command],
    };
  };
}

const NODE_ARGUMENTS_DOING_NOTHING = ["-e", "0"];
const TIME_LIMIT_OF_SANDBOX_PROBE_MS = 30_000;

export async function isSandboxUsableOnMachine(scratch: string, isolation: Isolation): Promise<boolean> {
  const spec = {
    program: process.execPath,
    args: NODE_ARGUMENTS_DOING_NOTHING,
    cwd: scratch,
    env: {},
    timeoutMs: TIME_LIMIT_OF_SANDBOX_PROBE_MS,
  };
  mkdirSync(scratch, { recursive: true });
  const result = await runCommand(scratch, holdCommandsInSandbox(isolation)(spec, scratch));
  return result?.exitCode === 0;
}
