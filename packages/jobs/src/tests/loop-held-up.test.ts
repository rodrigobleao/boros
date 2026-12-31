import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MS_PER_SECOND } from "@boros/kernel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROCESS_LIST_TIMEOUT_MS } from "../constants.ts";
import { reapJob, waitForJob } from "../control.ts";
import { recordOf } from "../job-files.ts";
import { startCommandNobodyWaitsFor } from "../testing/nobody-waits.ts";
import { inspectJob } from "../where-job-is.ts";

const LONGER_THAN_THE_LIMIT_OF_PS_MS = PROCESS_LIST_TIMEOUT_MS + MS_PER_SECOND;

let root = "";
let dir = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-loop-held-up-"));
  dir = join(root, "job");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await reapJob(dir);
  rmSync(root, { recursive: true, force: true });
});

function holdUpTheLoop(forMs: number): void {
  const until = Date.now() + forMs;
  while (Date.now() < until);
}

it("a living job is answered with its own result, and never signalled, when the loop is held up for longer than ps may take", async () => {
  const go = join(root, "go");
  const endsWhenTold = `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(go)})) process.exit(4); }, 20);`;
  await startCommandNobodyWaitsFor(dir, {
    program: process.execPath,
    args: ["-e", endsWhenTold],
    cwd: root,
    env: {},
    timeoutMs: 60_000,
  });
  const signalledWithoutResult: unknown[] = [];
  const kill = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, name) => {
    if (!existsSync(join(dir, "result.json"))) signalledWithoutResult.push([pid, name]);
    return kill(pid, name);
  });

  const waited = waitForJob(dir);
  holdUpTheLoop(LONGER_THAN_THE_LIMIT_OF_PS_MS);

  expect(await inspectJob(dir)).toEqual({ state: "running", pid: recordOf(dir)?.pid });
  writeFileSync(go, "");
  expect(await waited).toMatchObject({ state: "ended", result: { exitCode: 4, timedOut: false } });
  expect(signalledWithoutResult).toEqual([]);
});
