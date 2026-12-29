import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EffectRef } from "@boros/application";
import { nodeJob } from "@boros/jobs";
import { leaveFolderOfEndedJob, makeEndingsUnreadable } from "@boros/jobs/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

let runs = "";
beforeEach(() => {
  runs = mkdtempSync(join(tmpdir(), "boros-left-by-runs-"));
});
afterEach(() => rmSync(runs, { recursive: true, force: true }));

const runtime = () => new ProcessRuntime(runs, (dir) => nodeJob("never-started.ts", [dir]));

const runOf = (stream: string, id: string): EffectRef => ({
  stream: StreamIdSchema.parse(stream),
  id: EffectIdSchema.parse(id),
});

const endedAfter = (ref: EffectRef, start: string, count: number) => ({
  kind: "ended",
  work: { kind: "run", ref },
  start,
  count,
});

const refusal = (folder: string) => ({
  kind: "failed",
  why: expect.stringContaining(`What ended runs left in ${folder} may still be running: Error: EISDIR`),
});

describe("the processes that were ended after runs", () => {
  const first = runOf("stream-1", "run-1");
  const second = runOf("stream-1", "run-2");

  it("are told with their run, their start and their count, of all runs and of the one that is asked for", async () => {
    leaveFolderOfEndedJob(join(runs, "stream-1/run-1"), "5f0c", 2);
    leaveFolderOfEndedJob(join(runs, "stream-1/run-1"), "77dd", 1);
    leaveFolderOfEndedJob(join(runs, "stream-1/run-2"), "", 1);
    leaveFolderOfEndedJob(join(runs, "stream-1/run-3"), "33cc", 0);
    const ofFirst = [
      endedAfter(first, "stream-1/run-1:5f0c", 2),
      endedAfter(first, "stream-1/run-1:77dd", 1),
    ];
    const ofSecond = [endedAfter(second, "stream-1/run-2:", 1)];

    const told = await runtime().endProcessesLeftByEndedRuns();
    expect(told).toHaveLength(3);
    expect(told).toEqual(expect.arrayContaining([...ofFirst, ...ofSecond]));
    expect(await runtime().processesEndedAfterRun(first)).toEqual(ofFirst);
    expect(await runtime().processesEndedAfterRun(second)).toEqual(ofSecond);
    expect(await runtime().processesEndedAfterRun(runOf("stream-1", "run-3"))).toEqual([]);
    expect(await runtime().processesEndedAfterRun(runOf("stream-2", "run-1"))).toEqual([]);
  });

  it("are told for nobody when the names of the folder are not a stream and a run", async () => {
    leaveFolderOfEndedJob(join(runs, "not a stream/run-1"), "5f0c", 1);
    leaveFolderOfEndedJob(join(runs, "stream-1/not a run"), "77dd", 1);
    expect(await runtime().endProcessesLeftByEndedRuns()).toEqual([]);
  });

  it("are told beside the run whose folder cannot be read, which is named with why", async () => {
    leaveFolderOfEndedJob(join(runs, "stream-1/run-1"), "5f0c", 1);
    makeEndingsUnreadable(join(runs, "stream-1/run-2"));
    const unread = refusal(join(runs, "stream-1/run-2"));
    expect(await runtime().endProcessesLeftByEndedRuns()).toEqual([
      endedAfter(first, "stream-1/run-1:5f0c", 1),
      unread,
    ]);
    expect(await runtime().processesEndedAfterRun(second)).toEqual([unread]);
  });
});
