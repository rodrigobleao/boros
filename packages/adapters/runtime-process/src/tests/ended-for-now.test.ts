import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RecordedTroubles, runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { waitUntilGone } from "@boros/jobs/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

const root = mkdtempSync(join(tmpdir(), "boros-ended-for-now-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;
const WAIT = { timeout: 20_000, interval: 25 };

const startedAgain = (troubles?: RecordedTroubles) =>
  new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS, troubles);

let cases = 0;
function askFor(instructions: string) {
  const id = `run-${++cases}`;
  const path = join(root, id);
  mkdirSync(path);
  return runRequest({ path, id, instructions, limits: { costUsd: 1, timeoutMs: 60_000 } });
}

async function childNamedIn(path: string): Promise<number> {
  const file = join(path, "child.pid");
  return vi.waitUntil(() => existsSync(file) && Number(readFileSync(file, "utf8")), WAIT);
}

describe("a run that is ended for now", () => {
  it("ends with the process it started and leaves no report, keeps its workspace, and starts anew when asked again", async () => {
    const request = askFor("count child hang");
    const { path } = request.workspace;
    writeFileSync(join(path, "work.txt"), "half done");
    const ended = expect(startedAgain().start(request)).rejects.toThrow("ended without a report");
    const child = await childNamedIn(path);

    await startedAgain().endForNow(request.run);

    await ended;
    await waitUntilGone(child);
    expect(await startedAgain().underWay()).toEqual([]);
    const troubles = new RecordedTroubles();
    expect(await startedAgain(troubles).resume(request.run)).toBeUndefined();
    expect(troubles.told).toEqual([]);
    expect(await startedAgain().wasEndedForNow(request.run)).toBe(true);
    expect(readFileSync(join(path, "work.txt"), "utf8")).toBe("half done");
    expect(readFileSync(join(path, "count.txt"), "utf8")).toBe("x");

    const report = await startedAgain().start({ ...request, instructions: "count" });
    expect(report.ending).toEqual({ kind: "answered", answer: { status: "done", summary: "count" } });
    expect(readFileSync(join(path, "count.txt"), "utf8")).toBe("xx");
    expect(await startedAgain().wasEndedForNow(request.run)).toBe(false);
  });

  it("keeps the report that it had already left", async () => {
    const request = askFor("count");
    const report = await startedAgain().start(request);
    await startedAgain().endForNow(request.run);
    expect(await startedAgain().resume(request.run)).toEqual(report);
  });
});
