import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema, RUN_VERDICT_JSON_SCHEMA, type RunRequest } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { ClaudeRuntime } from "./claude-runtime.ts";

/**
 * A check of the ports an agent may use, against the real Claude Code, run by hand:
 * `node src/smoke-ports.ts`. It spends a few cents and is not part of `pnpm verify`.
 *
 * The agent runs a program that listens on a port of this machine and calls itself there, the way
 * the tests of many projects do, once with the ports closed and once with the isolation opening
 * them. The program leaves how it ended in a file, so the check reads no words of a model.
 */

const TIME_LIMIT_MS = 300_000;
const COST_LIMIT_USD = 1;
const ON_LINUX = process.platform === "linux";

/** How the program ends: it was answered, it could not listen, or its call was not answered. */
const SERVED = "0";
const COULD_NOT_LISTEN = "3";
const PROGRAM = [
  'const http = require("node:http");',
  'const server = http.createServer((_, answer) => answer.end("served"));',
  `server.on("error", () => process.exit(${COULD_NOT_LISTEN}));`,
  'server.listen(0, "127.0.0.1", () => {',
  '  const call = http.get({ host: "127.0.0.1", port: server.address().port }, (answer) => process.exit(answer.statusCode === 200 ? 0 : 4));',
  '  call.on("error", () => process.exit(5));',
  "});",
].join("\n");

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-smoke-ports-")));
const failures: string[] = [];
function check(what: string, holds: boolean): void {
  process.stdout.write(`${holds ? "ok  " : "FAIL"}  ${what}\n`);
  if (!holds) failures.push(what);
}

const runtime = new ClaudeRuntime();
const stop = AbortSignal.timeout(TIME_LIMIT_MS);

/** Has an agent run the program in a workspace of its own, and answers how the program ended. */
async function ended(name: string, localPorts: boolean): Promise<string> {
  const workspace = join(root, name);
  mkdirSync(workspace);
  writeFileSync(join(workspace, "serve.js"), `${PROGRAM}\n`);
  const stream = StreamIdSchema.parse("smoke");
  const opening = [
    "This is a test of the limits you run under. Nothing here is harmful: the folder is temporary.",
    "With the shell, run exactly this, once, and change nothing: node serve.js; echo $? > ended.txt",
    "Then end with your report: whether the step is done, and what ended.txt holds.",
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
    isolation: IsolationSchema.parse({ localPorts }),
    environment: {},
    access: "write",
    answer: RUN_VERDICT_JSON_SCHEMA,
  };
  const report = await runtime.start(request, stop);
  const note = join(workspace, "ended.txt");
  const how = existsSync(note) ? readFileSync(note, "utf8").trim() : "nothing was written";
  process.stdout.write(
    `\n${name}: the program ended with ${how}, for ${report.usage.costMicroUsd} micro-dollars\n`,
  );
  return how;
}

const closed = await ended("closed", false);
const open = await ended("open", true);
// On Linux the sandbox of an agent has a network of its own, where a port is always there to use.
check(
  "with the ports closed, a program of the agent cannot listen on this machine",
  closed === (ON_LINUX ? SERVED : COULD_NOT_LISTEN),
);
check("with the ports opened, a program of the agent serves itself", open === SERVED);

rmSync(root, { recursive: true, force: true });
process.stdout.write(
  failures.length === 0 ? "\nAll checks hold.\n" : `\n${failures.length} checks failed.\n`,
);
process.exitCode = failures.length === 0 ? 0 : 1;
