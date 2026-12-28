import { describe, expect, it } from "vitest";
import { type RunReport, RunReportSchema, type RunRequest } from "../agent/run-contract.ts";
import type { VendorRuntime } from "../agent/vendor-runtime.ts";

/** A runtime of a vendor, with one request to carry out. */
export type VendorRun = {
  readonly runtime: VendorRuntime;
  readonly request: RunRequest;
};

/** An order to stop, and the way to give it. An `AbortController` is one. */
export type StopOrder = {
  readonly signal: AbortSignal;
  abort(): void;
};

export type VendorRuns = {
  /** A run that this runtime carries out to a good end. */
  readonly answered: () => VendorRun | Promise<VendorRun>;
  /** A run that this runtime goes on with until it is told to stop. */
  readonly lasting: () => VendorRun | Promise<VendorRun>;
  /** A run whose program cannot be started, for a runtime that can be made to start one. */
  readonly unopened?: () => VendorRun | Promise<VendorRun>;
  /**
   * An order to stop that was not given yet: `() => new AbortController()`. The application has
   * nothing of the platform, so the tests of the adapter bring it.
   */
  readonly order: () => StopOrder;
};

/** A run that was told to stop did not do what was asked, and still says what it consumed. */
function expectCutShort(report: RunReport): void {
  expect(RunReportSchema.safeParse(report).success).toBe(true);
  expect(report.ending.kind).toBe("failed");
}

/**
 * What every runtime of a vendor owes the process of a run, whatever stands behind it. An adapter
 * calls this from its own tests with a runtime that needs no network.
 */
export function describeVendorRuntime(name: string, runs: VendorRuns): void {
  describe(`${name}, as the runtime of a vendor`, () => {
    it("answers a report that the contract accepts", async () => {
      const { runtime, request } = await runs.answered();
      const report = await runtime.start(request, runs.order().signal);
      expect(RunReportSchema.safeParse(report).success).toBe(true);
      expect(report.ending.kind).toBe("answered");
    });

    it("puts off a run whose program could not be started, saying it did not open, at no cost", async () => {
      if (runs.unopened === undefined) return;
      const { runtime, request } = await runs.unopened();
      const report = await runtime.start(request, runs.order().signal);
      expect(RunReportSchema.safeParse(report).success).toBe(true);
      const { ending } = report;
      expect(ending).toMatchObject({ kind: "postponed", unopened: true });
      expect(ending.kind === "postponed" ? ending.until : "no postponement").toBeUndefined();
      const { inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens, costMicroUsd } = report.usage;
      expect([inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens, costMicroUsd]).toEqual([
        0, 0, 0, 0, 0,
      ]);
    });

    it("ends when it is told to stop, as a run that failed", async () => {
      const { runtime, request } = await runs.lasting();
      const told = runs.order();
      const running = runtime.start(request, told.signal);
      told.abort();
      expectCutShort(await running);
    });

    it("ends in the same way when it was told to stop before it started", async () => {
      const { runtime, request } = await runs.lasting();
      const told = runs.order();
      told.abort();
      expectCutShort(await runtime.start(request, told.signal));
    });
  });
}
