import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeAgentRuntime, runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { holdUpLoopOnceLookBegan } from "@boros/jobs/testing";
import { afterAll } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";
import { readTemporaryFolderFoundBy } from "../testing/notes-of-run.ts";

const root = mkdtempSync(join(tmpdir(), "boros-runs-contract-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;
const LIMITS_OF_RUN_THAT_OUTLASTS = { costUsd: 1, timeoutMs: 60_000 };

const runtimeOfBorosStartedAnew = () =>
  new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS);

let cases = 0;

describeAgentRuntime("a runtime in a process of its own", () => {
  const path = join(root, `workspace-${++cases}`);
  mkdirSync(path);
  const requestTo = (instructions: string) => (id: string) =>
    runRequest({ path, id: `contract-${id}-${++cases}`, instructions });
  return {
    runtime: runtimeOfBorosStartedAnew(),
    request: requestTo("look"),
    unopened: requestTo("unopened"),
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
