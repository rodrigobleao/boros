import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { NO_USAGE } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

const root = mkdtempSync(join(tmpdir(), "boros-refused-runs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;
const runtime = new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS);

const SHORT_LIMIT_MS = 600;
const LONG_LIMIT_MS = 30_000;

const USAGE_OF_REFUSED_WORK = {
  ...NO_USAGE,
  outputTokens: 3,
  costMicroUsd: 500,
  turns: 2,
  model: "model-a",
};

function requestFollowing(id: string, instructions: string, timeoutMs: number) {
  const path = join(root, id);
  mkdirSync(path);
  return runRequest({ path, id, instructions, limits: { costUsd: 1, timeoutMs } });
}

describe("a run whose runtime waits until it is told to stop and then says that it could not take the work", () => {
  it("is put off past its time limit, with the report of its runtime untouched", async () => {
    const report = await runtime.start(requestFollowing("past-limit", "refused", SHORT_LIMIT_MS));

    expect(report).toStrictEqual({
      ending: {
        kind: "postponed",
        why: "The model is out of quota.",
        until: 1_800_000_000_000,
        model: "model-a",
        modelMissing: true,
      },
      usage: USAGE_OF_REFUSED_WORK,
      session: "session-2",
    });
  });

  it("is stopped, with no cause and not put off, when it was its owner who told it to stop", async () => {
    const request = requestFollowing("stopped", "count refused", LONG_LIMIT_MS);
    const waited = runtime.start(request);
    while (!existsSync(join(request.workspace.path, "count.txt"))) await sleep(POLL_MS);

    await runtime.stop(request.run);

    expect(await waited).toStrictEqual({
      ending: { kind: "failed", why: "The run was stopped." },
      usage: USAGE_OF_REFUSED_WORK,
      session: "session-2",
    });
  });
});

describe("a run past its time limit whose runtime says that it failed", () => {
  it("still fails with its time limit as the cause", async () => {
    const report = await runtime.start(requestFollowing("failed", "obey crash", SHORT_LIMIT_MS));

    expect(report).toStrictEqual({
      ending: {
        kind: "failed",
        why: "The run passed its time limit of 0 minutes and was stopped.",
        cause: "time_limit",
      },
      usage: NO_USAGE,
    });
  });
});
