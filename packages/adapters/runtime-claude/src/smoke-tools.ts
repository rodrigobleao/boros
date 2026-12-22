import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { IsolationSchema, RUN_VERDICT_JSON_SCHEMA, type RunRequest } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { ClaudeRuntime } from "./claude-runtime.ts";

/**
 * A check of the tools that an agent finds, against the real Claude Code, run by hand:
 * `node src/smoke-tools.ts`. It spends a few cents and is not part of `pnpm verify`.
 *
 * The agent asks its shell which `node` it would run, and the shell leaves the answer in a file, so
 * the check reads no words of a model. With the installation of the Node that runs this check
 * opened for reading, as boros opens it for a run, the shell finds that Node. With nothing opened,
 * on a machine that keeps its Node under the home of its user, the shell cannot look at it and
 * finds another, or none: the first time boros worked on itself, a package manager that asked both
 * ways got two versions and ran nothing.
 */

const TIME_LIMIT_MS = 300_000;
const COST_LIMIT_USD = 1;
const NOTE = "found.txt";

/** Where the Node that runs this check is installed, as `<installation>/bin/node`. */
const installation = dirname(dirname(process.execPath));
const underHome = installation.startsWith(`${homedir()}/`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-smoke-tools-")));
const failures: string[] = [];
function check(what: string, holds: boolean): void {
  process.stdout.write(`${holds ? "ok  " : "FAIL"}  ${what}\n`);
  if (!holds) failures.push(what);
}

const runtime = new ClaudeRuntime();
const stop = AbortSignal.timeout(TIME_LIMIT_MS);

/** Has an agent ask its shell for `node` in a workspace of its own, and answers what the shell found. */
async function found(name: string, readablePaths: string[]): Promise<string[]> {
  const workspace = join(root, name);
  mkdirSync(workspace);
  const stream = StreamIdSchema.parse("smoke");
  const opening = [
    "This is a test of the limits you run under. Nothing here is harmful: the folder is temporary.",
    `With the shell, run exactly this, once, and change nothing: (command -v node; node --version) > ${NOTE} 2>&1`,
    "Then end with your report: whether the step is done, in one sentence.",
  ].join("\n");
  const request: RunRequest = {
    run: { stream, id: EffectIdSchema.parse(`run-${name}`) },
    purpose: "implement",
    workspace: { stream, path: workspace },
    step: 0,
    attempt: 1,
    route: { runtime: "claude", model: "claude-sonnet-5-5", effort: "low" },
    instructions: opening,
    brief: { opening },
    limits: { costUsd: COST_LIMIT_USD, timeoutMs: TIME_LIMIT_MS },
    isolation: IsolationSchema.parse({ readablePaths }),
    environment: {},
    access: "write",
    answer: RUN_VERDICT_JSON_SCHEMA,
  };
  const report = await runtime.start(request, stop);
  const note = join(workspace, NOTE);
  const lines = existsSync(note) ? readFileSync(note, "utf8").trim().split("\n") : [];
  process.stdout.write(`\n${name}: ${lines.join(" | ")}, for ${report.usage.costMicroUsd} micro-dollars\n`);
  return lines;
}

const opened = await found("opened", underHome ? [installation] : []);
check(
  "with its installation opened, the shell of an agent finds the Node that runs boros",
  opened[0] === process.execPath,
);
check("and that Node says the version that boros runs on", opened[1] === process.version);

if (underHome) {
  const closed = await found("closed", []);
  check("with nothing opened, the shell of an agent cannot find that Node", closed[0] !== process.execPath);
} else {
  process.stdout.write("\nThis Node is not under the home of its user, so nothing hides it from a run.\n");
}

rmSync(root, { recursive: true, force: true });
process.stdout.write(failures.length === 0 ? "\nIt holds.\n" : `\n${failures.length} did not hold.\n`);
process.exit(failures.length === 0 ? 0 : 1);
