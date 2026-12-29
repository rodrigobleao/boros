import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RecordedTroubles, runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

const root = mkdtempSync(join(tmpdir(), "boros-lost-run-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;

describe("a run that was lost and is started again", () => {
  it("is no trouble any more once it leaves its report", async () => {
    const troubles = new RecordedTroubles();
    const runtime = new ProcessRuntime(
      join(root, "runs"),
      (dir) => nodeJob(RUNNER, [dir]),
      POLL_MS,
      troubles,
    );
    const path = join(root, "run-1");
    mkdirSync(path);
    const lost = runRequest({
      path,
      id: "run-1",
      instructions: "count die",
      limits: { costUsd: 1, timeoutMs: 30_000 },
    });
    await expect(runtime.start(lost)).rejects.toThrow("ended without a report");
    expect(await runtime.resume(lost.run)).toBeUndefined();
    expect(troubles.told).toHaveLength(1);

    const report = await runtime.start({ ...lost, instructions: "count" });
    expect(report.ending.kind).toBe("answered");
    const about = `the run run-1 of the stream ${lost.run.stream}`;
    expect(troubles.told.slice(1)).toEqual([{ about, wrong: [] }]);
  });
});
