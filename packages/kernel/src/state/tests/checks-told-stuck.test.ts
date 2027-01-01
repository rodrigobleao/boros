import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_GATE_NAME_CHARS } from "../../plan/plan.ts";
import { EffectIdSchema, ID_MAX_CHARS } from "../../shared/ids.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { type StreamEvent, StreamEventSchema } from "../events.ts";
import { findJobsToldStuckInRound } from "../events-beside-work.ts";

const ROUND = EffectIdSchema.parse("effect-7");
const OTHER_ROUND = EffectIdSchema.parse("effect-9");

type ChecksToldStuck = Extract<StreamEvent, { type: "ChecksToldStuck" }>;

const toldStuck: ChecksToldStuck = {
  type: "ChecksToldStuck",
  purpose: "change",
  commit: commitNumber(9),
  round: ROUND,
  stuckJobs: ["verify", "mutation (3)"],
  jobsWaiting: 5,
  jobsRunning: 0,
};
const wentOn = { type: "StuckChecksWentOn", purpose: "change", round: ROUND } as const;

const WRITTEN = [
  { form: "ChecksToldStuck", schema: StreamEventSchema, whole: toldStuck },
  {
    form: "RecordChecksToldStuck",
    schema: StreamCommandSchema,
    whole: { ...toldStuck, type: "RecordChecksToldStuck", ask: 4 },
  },
  { form: "StuckChecksWentOn", schema: StreamEventSchema, whole: wentOn },
  {
    form: "RecordStuckChecksWentOn",
    schema: StreamCommandSchema,
    whole: { ...wentOn, type: "RecordStuckChecksWentOn", ask: 4 },
  },
] as const;
const WRITTEN_OF_STUCK = WRITTEN.slice(0, 2);

describe("what is written of checks that were told stuck, and of those that went on", () => {
  const longestId = "e".repeat(ID_MAX_CHARS);
  const longestName = "j".repeat(MAX_GATE_NAME_CHARS);

  it.each(WRITTEN)("holds in $form the purpose and the round", ({ schema, whole }) => {
    for (const within of [{}, { purpose: "step" }, { purpose: "integration" }, { round: longestId }]) {
      expect(schema.parse({ ...whole, ...within })).toStrictEqual({ ...whole, ...within });
    }
    for (const wrong of [
      { purpose: "entry" },
      { purpose: undefined },
      { round: `${longestId}e` },
      { round: undefined },
    ]) {
      expect(schema.safeParse({ ...whole, ...wrong }).success).toBe(false);
    }
  });

  it.each(WRITTEN_OF_STUCK)("holds in $form the jobs and what was seen", ({ schema, whole }) => {
    for (const within of [
      { stuckJobs: ["v"] },
      { stuckJobs: [longestName] },
      { jobsWaiting: 1 },
      { jobsRunning: 3 },
    ]) {
      expect(schema.parse({ ...whole, ...within })).toStrictEqual({ ...whole, ...within });
    }
  });

  it.each([
    { commit: "main" },
    { commit: undefined },
    { stuckJobs: [] },
    { stuckJobs: [""] },
    { stuckJobs: ["verify", `${longestName}j`] },
    { stuckJobs: undefined },
    { jobsWaiting: 0 },
    { jobsWaiting: 1.5 },
    { jobsWaiting: undefined },
    { jobsRunning: -1 },
    { jobsRunning: 0.5 },
    { jobsRunning: undefined },
  ])("is refused of checks told stuck, in the event and in the command, with %j", (wrong) => {
    for (const { schema, whole } of WRITTEN_OF_STUCK) {
      expect(schema.safeParse({ ...whole, ...wrong }).success).toBe(false);
    }
  });

  it.each(["RecordChecksToldStuck", "RecordStuckChecksWentOn"])("names in %s the ask it is about", (form) => {
    const command = WRITTEN.find((each) => each.form === form)?.whole;
    expect(StreamCommandSchema.safeParse(command).success).toBe(true);
    expect(StreamCommandSchema.safeParse({ ...command, ask: undefined }).success).toBe(false);
  });
});

const findIn = (events: readonly StreamEvent[], round = ROUND) =>
  findJobsToldStuckInRound(
    events.map((body) => ({ body })),
    round,
  );

describe("whether a round is told stuck now", () => {
  const sent = { type: "ChecksSent", purpose: "change", commit: commitNumber(9), round: ROUND } as const;
  const toldAgain: ChecksToldStuck = {
    ...toldStuck,
    stuckJobs: ["lint", "verify"],
    jobsWaiting: 2,
    jobsRunning: 1,
  };

  it("is no while nobody told it, as in a log written before the event", () => {
    expect(findIn([])).toBeUndefined();
    expect(findIn([sent])).toBeUndefined();
  });

  it("is its jobs and what was seen, once it was told", () => {
    expect(findIn([sent, toldStuck])).toStrictEqual({
      stuckJobs: ["verify", "mutation (3)"],
      jobsWaiting: 5,
      jobsRunning: 0,
    });
  });

  it("is every job once and what was seen last, when it was told again", () => {
    expect(findIn([toldStuck, toldAgain])).toStrictEqual({
      stuckJobs: ["verify", "mutation (3)", "lint"],
      jobsWaiting: 2,
      jobsRunning: 1,
    });
  });

  it("is no once it went on", () => {
    expect(findIn([toldStuck, wentOn])).toBeUndefined();
    expect(findIn([toldStuck, toldAgain, wentOn])).toBeUndefined();
  });

  it("is only the jobs told since it went on, when it was told after that", () => {
    expect(findIn([toldStuck, wentOn, toldAgain])).toStrictEqual({
      stuckJobs: ["lint", "verify"],
      jobsWaiting: 2,
      jobsRunning: 1,
    });
  });

  it("is said of each round of a log by what was told of that one", () => {
    const ofOther = { ...toldAgain, round: OTHER_ROUND };
    expect(findIn([toldStuck, ofOther, wentOn])).toBeUndefined();
    expect(findIn([toldStuck, ofOther, wentOn], OTHER_ROUND)).toStrictEqual({
      stuckJobs: ["lint", "verify"],
      jobsWaiting: 2,
      jobsRunning: 1,
    });
    expect(findIn([toldStuck, ofOther, { ...wentOn, round: OTHER_ROUND }])?.stuckJobs).toEqual([
      "verify",
      "mutation (3)",
    ]);
  });

  it("is yes exactly when it was told after it last went on, whatever is told of another round", async () => {
    const tellings = fc.constantFrom<StreamEvent>(
      toldStuck,
      toldAgain,
      wentOn,
      sent,
      { ...toldStuck, round: OTHER_ROUND, stuckJobs: ["deploy"] },
      { ...wentOn, round: OTHER_ROUND },
    );
    await fc.assert(
      fc.property(fc.array(tellings, { maxLength: 12 }), (events) => {
        const lastTold = Math.max(events.lastIndexOf(toldStuck), events.lastIndexOf(toldAgain));
        const found = findIn(events);
        expect(found !== undefined).toBe(lastTold > events.lastIndexOf(wentOn));
        expect(found?.stuckJobs ?? []).not.toContain("deploy");
      }),
    );
  });
});
