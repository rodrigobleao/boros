import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { AgentRuntime } from "../ports.ts";
import {
  IsolationSchema,
  RUN_VERDICT_JSON_SCHEMA,
  RunReportSchema,
  type RunRequest,
} from "../run-contract.ts";

/** A request with the parts that every runtime needs, for tests that only care about a few of them. */
export function runRequest(parts: Partial<RunRequest> & { path: string; id?: string }): RunRequest {
  const { path, id, ...rest } = parts;
  const stream = StreamIdSchema.parse("stream-1");
  return {
    run: { stream, id: EffectIdSchema.parse(id ?? "run-1") },
    purpose: "implement",
    workspace: { stream, path },
    step: 0,
    attempt: 1,
    route: { runtime: "test" },
    instructions: "Do the step.",
    brief: { opening: "Do the step." },
    limits: { costUsd: 1, timeoutMs: 60_000 },
    isolation: IsolationSchema.parse({}),
    environment: {},
    access: "write",
    answer: RUN_VERDICT_JSON_SCHEMA,
    ...rest,
  };
}

export type RuntimeUnderTest = {
  readonly runtime: AgentRuntime;
  /** A request that this runtime carries out to a good end, under the given name. */
  readonly request: (id: string) => RunRequest;
  /**
   * A request, under the given name, for a run whose program cannot be started, for a runtime that
   * can be made to start one. Its report is kept and found again, like that of any run that ended.
   */
  readonly unopened?: (id: string) => RunRequest;
};

/**
 * What the application is owed by whatever starts its runs and finds them again. An adapter calls
 * this from its own tests. What carries out a run has a contract of its own, `describeVendorRuntime`.
 */
export function describeAgentRuntime(
  name: string,
  make: () => RuntimeUnderTest | Promise<RuntimeUnderTest>,
): void {
  describe(`${name}, as an agent runtime`, () => {
    it("knows nothing of a run that never started", async () => {
      const { runtime, request } = await make();
      expect(await runtime.resume(request("never-started").run)).toBeUndefined();
    });

    it("answers a report that the contract accepts", async () => {
      const { runtime, request } = await make();
      const report = await runtime.start(request("first"));
      expect(RunReportSchema.safeParse(report).success).toBe(true);
      expect(report.ending.kind).toBe("answered");
    });

    it("gives the same report, or none, when asked again about a run that ended", async () => {
      const { runtime, request } = await make();
      const asked = request("asked-twice");
      const report = await runtime.start(asked);
      const again = await runtime.resume(asked.run);
      if (again !== undefined) expect(again).toEqual(report);
    });

    it("says of a run whose program could not be started that it did not open, and says it again", async () => {
      const { runtime, unopened } = await make();
      if (unopened === undefined) return;
      const asked = unopened("unopened");
      const report = await runtime.start(asked);
      expect(RunReportSchema.safeParse(report).success).toBe(true);
      expect(report.ending).toMatchObject({ kind: "postponed", unopened: true });
      expect(await runtime.resume(asked.run)).toEqual(report);
    });

    it("does not take one run for another", async () => {
      const { runtime, request } = await make();
      await runtime.start(request("one"));
      expect(await runtime.resume(request("another").run)).toBeUndefined();
    });
  });
}
