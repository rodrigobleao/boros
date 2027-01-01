import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EffectRef } from "@boros/application";
import { PRINTED_KEY, TEXT_WITH_KEY, TEXT_WITH_MARK } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { leaveFolderOfEndedJob, leaveFolderOfLostJob, makeEndingsUnreadable } from "@boros/jobs/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

let runs = "";
beforeEach(() => {
  runs = mkdtempSync(join(tmpdir(), "boros-left-by-runs-"));
});
afterEach(() => rmSync(runs, { recursive: true, force: true }));

const LONGEST_OUTPUT_END_BYTES = 4 * 1024;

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

  it("are told beside each start of a run that was lost, with what it printed but for its keys", async () => {
    const folder = join(runs, "stream-1/run-1");
    leaveFolderOfEndedJob(folder, "5f0c", 2);
    leaveFolderOfLostJob(folder, {
      start: "77dd",
      ending: { kind: "exit_code", exitCode: 7 },
      lastAliveAtMs: 1_800_000_000_000,
      ranForMs: 3_422_250,
      outputEnd: TEXT_WITH_KEY,
    });
    leaveFolderOfLostJob(join(runs, "not a stream/run-1"), { start: "33cc", ending: { kind: "not_known" } });
    const lost = {
      kind: "lost",
      work: { kind: "run", ref: first },
      start: "stream-1/run-1:77dd",
      lost: {
        ending: { kind: "exit_code", exitCode: 7 },
        lastAliveAt: 1_800_000_000_000,
        ranForMs: 3_422_250,
        outputEnd: TEXT_WITH_MARK,
      },
    };

    const told = [lost, endedAfter(first, "stream-1/run-1:5f0c", 2)];
    expect(await runtime().processesEndedAfterRun(first)).toEqual(told);
    expect(await runtime().endProcessesLeftByEndedRuns()).toEqual(told);
  });

  it("are told with no part of a key that was cut where the output that is kept begins", async () => {
    const printed = `${PRINTED_KEY.slice(9)} was refused\n`;
    const outputEnd = printed + ".".repeat(LONGEST_OUTPUT_END_BYTES - printed.length);
    const lost = { start: "77dd", ending: { kind: "not_known" }, outputEnd } as const;
    leaveFolderOfLostJob(join(runs, "stream-1/run-1"), lost);
    const [told] = await runtime().processesEndedAfterRun(first);
    expect(told).toMatchObject({ lost: { outputEnd: expect.stringMatching(/^ was refused\n\.+$/) } });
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
