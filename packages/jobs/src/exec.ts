import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { COMMAND_FILE, OWNER_ONLY_FOLDER_MODE } from "./constants.ts";
import { startJob, waitForJob } from "./control.ts";
import { writeWhole } from "./job-files.ts";
import { inspectJob } from "./where-job-is.ts";

export const ExecSpecSchema = z.object({
  program: z.string().min(1),
  args: z.array(z.string()),
  cwd: z.string().min(1),
  env: z.record(z.string(), z.string()),
  timeoutMs: z.number().int().positive(),
});
export type ExecSpec = z.infer<typeof ExecSpecSchema>;

export type HeldCommand = ExecSpec & { readonly makeFolderReady?: (() => void) | undefined };

/**
 * Something that changes how a command is run without changing what it does, such as putting it in a
 * sandbox. It may keep files of its own in the folder of the job.
 */
export type ExecWrapper = (spec: ExecSpec, dir: string) => HeldCommand;

/** How the command ended. `startError` says why it could not start at all. */
export const ExecResultSchema = z.object({
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  startError: z.string().optional(),
  tookMs: z.number().int().min(0).optional(),
});
export type ExecResult = z.infer<typeof ExecResultSchema>;

/** Node runs the entry point of a job from its source, without printing what is experimental about that. */
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

const EXEC_MAIN = fileURLToPath(new URL("./exec-main.ts", import.meta.url));

/** How to run one of the entry points of boros as a job: with this same Node. */
export function nodeJob(script: string, args: readonly string[]): { program: string; args: string[] } {
  return { program: process.execPath, args: [...NODE_FLAGS, script, ...args] };
}

/**
 * Runs a command as a job and waits for it, unless the folder shows that it already ran: then the
 * result that is there is the answer, and a command still running is waited for instead of started
 * again. Nothing when the job is gone without a result. `sharedStop` is a mark that stops this
 * command together with others.
 */
export async function runCommand(
  dir: string,
  { makeFolderReady, ...spec }: HeldCommand,
  slowestPollMs?: number,
  sharedStop?: string,
): Promise<ExecResult | undefined> {
  const before = await inspectJob(dir);
  if (before.state === "absent" || before.state === "lost") {
    mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_FOLDER_MODE });
    writeWhole(join(dir, COMMAND_FILE), spec);
    await startJob(dir, {
      ...nodeJob(EXEC_MAIN, [dir]),
      makeFolderReady,
      ...(sharedStop === undefined ? {} : { sharedStop }),
    });
  }
  const end = await waitForJob(dir, slowestPollMs);
  if (end.state !== "ended") return undefined;
  const parsed = ExecResultSchema.safeParse(end.result);
  return parsed.success ? parsed.data : undefined;
}
