import { describe, expect, it } from "vitest";
import { decideParallelism, type LoadSignals, type ParallelLimits } from "./parallel";

const limits: ParallelLimits = { maxAgents: 6, cpuLimit: 0.9, memoryLimit: 0.9, maxMergeQueue: 3 };
const calm: LoadSignals = {
  cpu: 0.1,
  memory: 0.1,
  rateLimitedRecently: false,
  mergeQueue: 0,
  freeDiskGb: 100,
};

describe("decideParallelism and a full merge queue (FIX-247)", () => {
  it("starts no new card while the merge queue is full", () => {
    const d = decideParallelism(1, 4, { ...calm, mergeQueue: 3 }, limits);
    expect(d.allowed).toBe(1);
    expect(d.limitedBy).toBe("merge queue 3");
  });

  it("lets cards a restart interrupted resume through a full merge queue, within maxAgents", () => {
    expect(decideParallelism(1, 7, { ...calm, mergeQueue: 3 }, limits, { resuming: true }).allowed).toBe(6);
  });

  it("lets interrupted cards resume when nothing runs and the merge queue is full", () => {
    expect(decideParallelism(0, 2, { ...calm, mergeQueue: 3 }, limits, { resuming: true }).allowed).toBe(2);
  });

  it("still holds resumes for the machine's limits", () => {
    const d = decideParallelism(1, 7, { ...calm, mergeQueue: 3, cpu: 0.95 }, limits, { resuming: true });
    expect(d.allowed).toBe(1);
    expect(d.limitedBy).toBe("CPU 95%");
  });
});
