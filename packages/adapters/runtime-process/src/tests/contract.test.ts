import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeAgentRuntime, runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { holdUpLoopOnceLookBegan } from "@boros/jobs/testing";
import { afterAll, expect } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";
import { readTemporaryFolderFoundBy } from "../testing/notes-of-run.ts";

const root = mkdtempSync(join(tmpdir(), "boros-runs-contract-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;
const WAIT_FOR_START = { timeout: 20_000, interval: 25 };
const LIMITS_OF_RUN_THAT_OUTLASTS = { costUsd: 1, timeoutMs: 60_000 };

const runtimeOfBorosStartedAnew = () =>
  new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS);

let cases = 0;

describeAgentRuntime("a runtime in a process of its own", () => {
  const path = join(root, `workspace-${++cases}`);
  mkdirSync(path);
  const requestTo = (instructions: string) => (id: string) =>
    runRequest({ path, id: `contract-${id}-${++cases}`, instructions });
  const runtime = runtimeOfBorosStartedAnew();
  return {
    runtime,
    request: requestTo("look"),
    unopened: requestTo("unopened"),
    loseStart: async (asked, way) => {
      const instructions = way === "killed" ? "die" : "count hang";
      const lost = expect(runtime.start({ ...asked, instructions })).rejects.toThrow(
        "ended without a report",
      );
      if (way === "ended_by_boros") {
        await expect.poll(() => existsSync(join(path, "count.txt")), WAIT_FOR_START).toBe(true);
        await runtime.endForNow(asked.run);
      }
      await lost;
    },
    loseStartThatSaid: async (asked, sessions) => {
      const instructions = [...sessions.map((session) => `say:${session}`), "die"].join(" ");
      await expect(runtime.start({ ...asked, instructions })).rejects.toThrow("ended without a report");
    },
    temporaryFolderFoundThenUsedBy: (run) => readTemporaryFolderFoundBy({ run, workspace: { path } }),
    isTemporaryFolderThere: existsSync,
    waiterHeldUp: {
      runtimeOfBorosStartedAnew: runtimeOfBorosStartedAnew(),
      outlastingTheHoldUp: (id) => ({
        ...requestTo("count until-told slow")(id),
        limits: LIMITS_OF_RUN_THAT_OUTLASTS,
      }),
      holdUpWhoeverWaits: async () => {
        await holdUpLoopOnceLookBegan();
        writeFileSync(join(path, "go"), "");
      },
      timesCarriedOut: () => {
        const counted = join(path, "count.txt");
        return existsSync(counted) ? readFileSync(counted, "utf8").length : 0;
      },
    },
  };
});
