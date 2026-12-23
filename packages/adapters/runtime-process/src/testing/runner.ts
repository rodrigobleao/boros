import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunReport, RunRequest, VendorRuntime } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { runAsJob } from "../run-as-job.ts";

/**
 * The process of a run, for the tests of this package. Its runtime reads what to do from the
 * instructions of the request: a list of words, each one a small behavior.
 */
const SLEEPER = ["-e", "setTimeout(() => {}, 60000)"];

async function behave(word: string, request: RunRequest, stop: AbortSignal): Promise<void> {
  const inWorkspace = (name: string) => join(request.workspace.path, name);
  if (word === "count") appendFileSync(inWorkspace("count.txt"), "x");
  if (word === "child") {
    const child = spawn(process.execPath, SLEEPER, { stdio: "ignore" });
    writeFileSync(inWorkspace("child.pid"), String(child.pid));
  }
  if (word === "slow") await sleep(1_500);
  if (word === "hang") await sleep(60_000);
  if (word === "obey") await sleep(60_000, undefined, { signal: stop }).catch(() => undefined);
  if (word === "crash") throw new Error("the vendor is down");
  if (word === "die") process.kill(process.pid, "SIGKILL");
}

/** What a runtime says of a run whose program could not be started: it consumed nothing. */
const UNOPENED: RunReport = {
  ending: { kind: "postponed", why: "spawn claude ENOENT", unopened: true },
  usage: NO_USAGE,
};

const runtime: VendorRuntime = {
  async start(request, stop): Promise<RunReport> {
    if (request.instructions === "unopened") return UNOPENED;
    for (const word of request.instructions.split(" ")) await behave(word, request, stop);
    const usage = { ...NO_USAGE, outputTokens: 7, costMicroUsd: 1_000 };
    const answer = { status: "done", summary: request.instructions };
    return { ending: { kind: "answered", answer }, usage, session: "session-1" };
  },
};

await runAsJob(process.argv.at(-1) ?? "", () => runtime, 500);
