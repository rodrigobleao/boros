import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunReport, RunRequest, SaySession, VendorRuntime } from "@boros/application";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { SESSION_FILE } from "../constants.ts";
import { runAsJob } from "../run-as-job.ts";
import { actInTemporaryFolder } from "./temporary-words.ts";

const EXIT_CODE_OF_RUNNER_THAT_EXITS = 7;

const START_OF_WORD_THAT_SAYS_SESSION = "say:";

const SLEEPER = ["-e", "setTimeout(() => {}, 60000)"];

async function behave(
  word: string,
  request: RunRequest,
  stop: AbortSignal,
  saySession: SaySession,
): Promise<void> {
  if (word.startsWith(START_OF_WORD_THAT_SAYS_SESSION))
    saySession(word.slice(START_OF_WORD_THAT_SAYS_SESSION.length));
  if (word === "block-session") mkdirSync(join(process.argv.at(-1) ?? "", SESSION_FILE));
  const inWorkspace = (name: string) => join(request.workspace.path, name);
  if (word === "count") appendFileSync(inWorkspace("count.txt"), "x");
  if (word === "child") {
    const child = spawn(process.execPath, SLEEPER, { stdio: "ignore" });
    writeFileSync(inWorkspace("child.pid"), String(child.pid));
  }
  while (word === "until-told" && !existsSync(inWorkspace("go"))) await sleep(20);
  await actInTemporaryFolder(word, request);
  if (word === "slow") await sleep(1_500);
  if (word === "hang") await sleep(60_000);
  if (word === "obey" || word === "refused")
    await sleep(60_000, undefined, { signal: stop }).catch(() => undefined);
  if (word === "print") writeSync(process.stdout.fd, readFileSync(inWorkspace("words.txt")));
  if (word === "exit") process.exit(EXIT_CODE_OF_RUNNER_THAT_EXITS);
  if (word === "crash") throw new Error("the vendor is down");
  if (word === "die") process.kill(process.pid, "SIGKILL");
}

const REPORT_OF_UNSTARTED_PROGRAM: RunReport = {
  ending: { kind: "postponed", why: "spawn claude ENOENT", unopened: true },
  usage: NO_USAGE,
};

const REPORT_OF_REFUSED_WORK: RunReport = {
  ending: {
    kind: "postponed",
    why: "The model is out of quota.",
    until: InstantSchema.parse(1_800_000_000_000),
    model: "model-a",
    modelMissing: true,
  },
  usage: { ...NO_USAGE, outputTokens: 3, costMicroUsd: 500, turns: 2, model: "model-a" },
  session: "session-2",
};

const runtime: VendorRuntime = {
  async start(request, stop, saySession): Promise<RunReport> {
    if (request.instructions === "unopened") return REPORT_OF_UNSTARTED_PROGRAM;
    for (const word of request.instructions.split(" ")) await behave(word, request, stop, saySession);
    if (request.instructions.split(" ").includes("refused")) return REPORT_OF_REFUSED_WORK;
    const usage = { ...NO_USAGE, outputTokens: 7, costMicroUsd: 1_000 };
    const answer = { status: "done", summary: request.instructions };
    return { ending: { kind: "answered", answer }, usage, session: "session-1" };
  },
};

await runAsJob(process.argv.at(-1) ?? "", () => runtime, 500);
