import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type EffectRef, IsolationSchema, RunReportSchema, type RunRequest } from "../agent/run-contract.ts";
import type { AgentRuntime } from "../ports.ts";
import { RUN_VERDICT_JSON_SCHEMA } from "../runs/run-answer.ts";
import { describeKeptSessionsOfRuns, type RuntimeThatKeepsSessions } from "./kept-sessions-contract.ts";
import { describeLostStartsOfRuns, type RuntimeThatLosesStarts } from "./lost-starts-contract.ts";

const LONGEST_START_OF_WORK_MS = 20_000;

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

/** The same request, under the same id, in a stream other than that of `runRequest`. */
function inAnotherStream(request: RunRequest): RunRequest {
  const stream = StreamIdSchema.parse("stream-2");
  return { ...request, run: { ...request.run, stream }, workspace: { ...request.workspace, stream } };
}

export type RuntimeWithWaiterHeldUp = {
  readonly runtimeOfBorosStartedAnew: AgentRuntime;
  readonly outlastingTheHoldUp: (id: string) => RunRequest;
  readonly holdUpWhoeverWaits: () => Promise<void>;
  readonly timesCarriedOut: (request: RunRequest) => number;
};

export type TemporaryFolderFound = { readonly path: string; readonly names: readonly string[] };

type RuntimeThatLosesRuns = RuntimeThatLosesStarts & RuntimeThatKeepsSessions;

export type RuntimeUnderTest = RuntimeThatLosesRuns & {
  readonly runtime: AgentRuntime;
  /** A request that this runtime carries out to a good end, under the given name. */
  readonly request: (id: string) => RunRequest;
  /**
   * A request, under the given name, for a run whose program cannot be started, for a runtime that
   * can be made to start one. Its report is kept and found again, like that of any run that ended.
   */
  readonly unopened?: (id: string) => RunRequest;
  readonly waiterHeldUp?: RuntimeWithWaiterHeldUp;
  readonly temporaryFolderFoundThenUsedBy: (run: EffectRef) => TemporaryFolderFound;
  readonly isTemporaryFolderThere: (path: string) => boolean;
};

/**
 * What the application is owed by whatever starts its runs and finds them again. An adapter calls
 * this from its own tests. What carries out a run has a contract of its own, `describeVendorRuntime`.
 */
export function describeAgentRuntime(
  name: string,
  make: () => RuntimeUnderTest | Promise<RuntimeUnderTest>,
): void {
  describeLostStartsOfRuns(name, make);
  describeKeptSessionsOfRuns(name, make);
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

    it("waits for a run that is alive and carries it out once, though whoever waits was held up for longer than a look may take", async () => {
      const { runtime, waiterHeldUp } = await make();
      if (waiterHeldUp === undefined) return;
      const { runtimeOfBorosStartedAnew, outlastingTheHoldUp, holdUpWhoeverWaits, timesCarriedOut } =
        waiterHeldUp;
      const asked = outlastingTheHoldUp("held-up");
      const started = runtime.start(asked);
      await expect.poll(() => timesCarriedOut(asked), { timeout: LONGEST_START_OF_WORK_MS }).toBe(1);

      const takenUp = runtimeOfBorosStartedAnew.resume(asked.run);
      await holdUpWhoeverWaits();

      const report = await takenUp;
      expect(report?.ending.kind).toBe("answered");
      expect(await started).toEqual(report);
      expect(timesCarriedOut(asked)).toBe(1);
    });

    it("does not take one run for another", async () => {
      const { runtime, request } = await make();
      await runtime.start(request("one"));
      expect(await runtime.resume(request("another").run)).toBeUndefined();
    });

    it("does not take a run for one of the same id in another stream", async () => {
      // One call to `request`: a runtime under test may make every id it is given its own.
      const { runtime, request } = await make();
      const first = request("same-id");
      await runtime.start(first);
      expect(await runtime.resume(inAnotherStream(first).run)).toBeUndefined();
    });

    it("carries out a run of the same id in another stream, and keeps both reports", async () => {
      // The two runs end differently, so that a report of one cannot pass for the other. The second
      // takes the id of the first: a runtime under test may make every id it is given its own.
      const { runtime, request, unopened } = await make();
      if (unopened === undefined) return;
      const first = unopened("same-id-unopened");
      const second = inAnotherStream({ ...request("same-id-carried"), run: first.run });
      const report = await runtime.start(first);
      const own = await runtime.start(second);
      expect(own.ending.kind).toBe("answered");
      expect(await runtime.resume(first.run)).toEqual(report);
      const found = await runtime.resume(second.run);
      if (found !== undefined) expect(found).toEqual(own);
    });

    it("gives each run a temporary folder of its own, empty, that is gone once the run ended", async () => {
      const { runtime, request, temporaryFolderFoundThenUsedBy, isTemporaryFolderThere } = await make();
      const one = request("temporary-folder");
      const atOnce = [one, inAnotherStream(one), request("other-temporary-folder")];
      await Promise.all(atOnce.map((each) => runtime.start(each)));

      const found = atOnce.map(({ run }) => temporaryFolderFoundThenUsedBy(run));
      expect(new Set(found.map(({ path }) => path)).size).toBe(atOnce.length);
      expect(found.flatMap(({ names }) => names)).toEqual([]);
      expect(found.filter(({ path }) => isTemporaryFolderThere(path))).toEqual([]);
    });

    it("gives a run that is carried out again an empty temporary folder, gone once it ended and was looked for", async () => {
      const { runtime, request, temporaryFolderFoundThenUsedBy, isTemporaryFolderThere } = await make();
      const asked = request("temporary-folder-again");
      await runtime.start(asked);
      await runtime.start(asked);
      await runtime.resume(asked.run);

      const { names, path } = temporaryFolderFoundThenUsedBy(asked.run);
      expect(names).toEqual([]);
      expect(isTemporaryFolderThere(path)).toBe(false);
    });
  });
}
