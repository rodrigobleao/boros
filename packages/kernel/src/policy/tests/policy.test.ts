import { describe, expect, it } from "vitest";
import { MAX_STEPS } from "../../plan/plan.ts";
import { PolicySchema } from "../policy.ts";
import { interviewerOf, proposerOf, reviewerOf, routeOf } from "../routing.ts";

const routes = { implement: { runtime: "scripted" } };

/** A stream in the hands of its usual route, and one that was handed to the rescue. */
const USUAL = { rescued: false, contender: undefined };
const RESCUED = { rescued: true, contender: undefined };

describe("the policy", () => {
  it("has a default for every value except who does the work", () => {
    expect(PolicySchema.parse({ routes })).toEqual({
      maxAttemptsPerStep: 2,
      maxRunsWithoutTurn: 3,
      maxDesignNoteChars: 30_000,
      maxConcurrentStreams: 2,
      streamsEnteringTogether: 1,
      longestPassMinutes: 60,
      routes: { ...routes, compete: [] },
      budget: { runUsd: 10, streamUsd: 50, runMinutes: 30 },
      quota: { retryMinutes: 10, longestHoldMinutes: 60 },
      revisit: { times: 2, afterMinutes: 10 },
      effectTries: { firstPauseSeconds: 60, maxPauseSeconds: 900 },
      forgeReads: { maxPauseSeconds: 300, tellAfterMinutes: 30 },
      outsideTries: { times: 4, firstWaitMinutes: 10, maxWaitMinutes: 240 },
      risk: expect.objectContaining({ otherwise: "T1", largeChangeLines: 400, autonomy: "T2" }),
      gates: { rerunsOnFailure: 1, shortMendLines: 5 },
      review: { fromTier: "T2", maxRounds: 2 },
      replan: { times: 1 },
      workspaces: { shelveAfterDays: 3 },
      disk: { floorGigabytes: 5 },
      backup: { keepCount: 7, everyHours: 24 },
      updateTrial: { proveWithinMinutes: 15, maxEndsBeforeProof: 2 },
      health: { passMinutes: 15 },
    });
    expect(PolicySchema.safeParse({}).success).toBe(false);
  });

  it("refuses a value outside its declared range", () => {
    const refuses = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(false);
    refuses({ maxAttemptsPerStep: 0 });
    refuses({ maxAttemptsPerStep: 6 });
    refuses({ maxRunsWithoutTurn: 0 });
    refuses({ maxRunsWithoutTurn: 11 });
    refuses({ maxRunsWithoutTurn: 1.5 });
    refuses({ maxConcurrentStreams: 17 });
    refuses({ maxConcurrentStreams: 1.5 });
    refuses({ longestPassMinutes: -1 });
    refuses({ longestPassMinutes: 1_441 });
    refuses({ longestPassMinutes: 1.5 });
    refuses({ budget: { runUsd: 0 } });
    refuses({ budget: { streamUsd: 1_001 } });
    refuses({ budget: { runMinutes: 0 } });
    refuses({ quota: { retryMinutes: 0 } });
    refuses({ quota: { longestHoldMinutes: 0 } });
    refuses({ quota: { longestHoldMinutes: 1_441 } });
    refuses({ quota: { longestHoldMinutes: 1.5 } });
    refuses({ gates: { rerunsOnFailure: -1 } });
    refuses({ gates: { rerunsOnFailure: 4 } });
    refuses({ gates: { rerunsOnFailure: 0.5 } });
    refuses({ gates: { shortMendLines: -1 } });
    refuses({ gates: { shortMendLines: 21 } });
    refuses({ gates: { shortMendLines: 1.5 } });
    refuses({ gates: { reruns: 1 } });
    refuses({ replan: { times: -1 } });
    refuses({ replan: { times: 2 } });
    refuses({ replan: { times: 0.5 } });
    refuses({ backup: { keepCount: -1 } });
    refuses({ backup: { keepCount: 367 } });
    refuses({ backup: { keepCount: 1.5 } });
    refuses({ backup: { keepDays: 7 } });
    refuses({ backup: { everyHours: 0 } });
    refuses({ backup: { everyHours: 8_761 } });
    refuses({ backup: { everyHours: 1.5 } });
    refuses({ effectTries: { firstPauseSeconds: -1 } });
    refuses({ effectTries: { firstPauseSeconds: 3_601, maxPauseSeconds: 3_600 } });
    refuses({ effectTries: { firstPauseSeconds: 0.5 } });
    refuses({ effectTries: { maxPauseSeconds: 0 } });
    refuses({ effectTries: { maxPauseSeconds: 3_601 } });
    refuses({ effectTries: { maxPauseSeconds: 59 } });
    refuses({ effectTries: { firstPauseSeconds: 120, maxPauseSeconds: 119 } });
    refuses({ effectTries: { pauseSeconds: 60 } });
    refuses({ workspaces: { shelveAfterDays: -1 } });
    refuses({ workspaces: { shelveAfterDays: 366 } });
    refuses({ workspaces: { shelveAfterDays: 1.5 } });
    refuses({ workspaces: { shelveAfterHours: 12 } });
    refuses({ disk: { floorGigabytes: -1 } });
    refuses({ disk: { floorGigabytes: 1_000_001 } });
    refuses({ disk: { floorGigabytes: 0.5 } });
    refuses({
      routes: {
        ...routes,
        compete: [routes.implement, routes.implement, routes.implement, routes.implement],
      },
    });
    refuses({ routes: { implement: { runtime: "Not A Name" } } });
    refuses({ routes: { implement: { runtime: "claude", effort: "extreme" } } });
  });

  it("says, at the longest pause, that it cannot be shorter than the first", () => {
    const parsed = PolicySchema.safeParse({
      routes,
      effectTries: { firstPauseSeconds: 120, maxPauseSeconds: 119 },
    });
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        path: ["effectTries", "maxPauseSeconds"],
        message: "The longest pause between the tries of an effect cannot be shorter than the first.",
      }),
    ]);
  });

  it("accepts the edges of each range", () => {
    const accepts = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(true);
    accepts({ maxAttemptsPerStep: 1, maxConcurrentStreams: 16 });
    accepts({ maxAttemptsPerStep: 5, maxConcurrentStreams: 1 });
    accepts({ maxRunsWithoutTurn: 1 });
    accepts({ maxRunsWithoutTurn: 10 });
    accepts({ budget: { runUsd: 0.05, streamUsd: 1_000, runMinutes: 240 } });
    accepts({ longestPassMinutes: 0 });
    accepts({ longestPassMinutes: 1_440 });
    accepts({ quota: { longestHoldMinutes: 1 } });
    accepts({ quota: { longestHoldMinutes: 1_440 } });
    accepts({ gates: { rerunsOnFailure: 0 } });
    accepts({ gates: { rerunsOnFailure: 3 } });
    accepts({ gates: { shortMendLines: 0 } });
    accepts({ gates: { shortMendLines: 20 } });
    accepts({ replan: { times: 0 } });
    accepts({ replan: { times: 1 } });
    accepts({ backup: { keepCount: 0 } });
    accepts({ backup: { keepCount: 366 } });
    accepts({ backup: { everyHours: 1 } });
    accepts({ backup: { everyHours: 8_760 } });
    accepts({ effectTries: { firstPauseSeconds: 0, maxPauseSeconds: 1 } });
    accepts({ effectTries: { firstPauseSeconds: 3_600, maxPauseSeconds: 3_600 } });
    accepts({ effectTries: { firstPauseSeconds: 120, maxPauseSeconds: 120 } });
    accepts({ workspaces: { shelveAfterDays: 0 } });
    accepts({ workspaces: { shelveAfterDays: 365 } });
    accepts({ routes: { ...routes, compete: [routes.implement, routes.implement, routes.implement] } });
    accepts({ routes: { implement: { runtime: "claude", model: "claude-sonnet-5-5", effort: "medium" } } });
  });

  it("backs up once a day when it says how many backups are kept and not how often one is taken", () => {
    expect(PolicySchema.parse({ routes, backup: { keepCount: 3 } }).backup).toEqual({
      keepCount: 3,
      everyHours: 24,
    });
  });

  it("keeps the most steps of one stream as the policy says it, at both ends of its range too, and has none when left out", () => {
    const mostStepsOf = (part: object) => PolicySchema.parse({ routes, ...part }).maxStepsPerStream;
    expect(mostStepsOf({ maxStepsPerStream: 1 })).toBe(1);
    expect(mostStepsOf({ maxStepsPerStream: 2 })).toBe(2);
    expect(mostStepsOf({ maxStepsPerStream: MAX_STEPS })).toBe(20);
    expect(PolicySchema.parse({ routes })).not.toHaveProperty("maxStepsPerStream");
  });

  it("refuses a most steps of one stream outside its range, or not whole", () => {
    for (const maxStepsPerStream of [0, MAX_STEPS + 1, 1.5, "2", null]) {
      expect(PolicySchema.safeParse({ routes, maxStepsPerStream }).success).toBe(false);
    }
  });

  it("lets one stream enter the trunk at a time when left out, and from 1 to 16 together as it says", () => {
    const numberIn = (written: object) => PolicySchema.parse({ routes, ...written }).streamsEnteringTogether;
    expect(numberIn({})).toBe(1);
    for (const number of [1, 2, 16]) expect(numberIn({ streamsEnteringTogether: number })).toBe(number);
  });

  it("refuses a number of streams that enter together outside 1 to 16, or not whole", () => {
    for (const streamsEnteringTogether of [0, 17, -1, 2.5, "3", null])
      expect(PolicySchema.safeParse({ routes, streamsEnteringTogether }).success).toBe(false);
  });

  it("sends the rounds of checks in order only when the policy says so, and has no such key when left out", () => {
    const gatesOf = (gates: object) => PolicySchema.parse({ routes, gates }).gates;
    expect(gatesOf({ sendChecksInOrder: true }).sendChecksInOrder).toBe(true);
    expect(gatesOf({ sendChecksInOrder: false }).sendChecksInOrder).toBe(false);
    for (const leftOut of [PolicySchema.parse({ routes }).gates, gatesOf({}), gatesOf({ shortMendLines: 5 })])
      expect(leftOut).toStrictEqual({ rerunsOnFailure: 1, shortMendLines: 5 });
  });

  it("refuses the key that sends the rounds in order when it is misspelled, or neither true nor false", () => {
    for (const gates of [
      { sendCheckInOrder: true },
      { sendChecksinOrder: true },
      { sendChecksInOrder: "true" },
      { sendChecksInOrder: 1 },
      { sendChecksInOrder: null },
    ]) {
      expect(PolicySchema.safeParse({ routes, gates }).success).toBe(false);
    }
    expect(PolicySchema.safeParse({ routes, sendChecksInOrder: true }).success).toBe(false);
  });

  it("keeps the longest design note as the policy says it, at both ends of its range too", () => {
    const longestDesignNoteOf = (maxDesignNoteChars: number) =>
      PolicySchema.parse({ routes, maxDesignNoteChars }).maxDesignNoteChars;
    expect(longestDesignNoteOf(12_345)).toBe(12_345);
    expect(longestDesignNoteOf(1_000)).toBe(1_000);
    expect(longestDesignNoteOf(50_000)).toBe(50_000);
  });

  it("refuses a longest design note one character outside its range, or not whole", () => {
    const refuses = (maxDesignNoteChars: number) =>
      expect(PolicySchema.safeParse({ routes, maxDesignNoteChars }).success).toBe(false);
    refuses(999);
    refuses(50_001);
    refuses(30_000.5);
  });

  it("gives the route of a run", () => {
    const policy = PolicySchema.parse({ routes });
    expect(routeOf(policy, USUAL)).toEqual({ runtime: "scripted" });
  });

  it("sends a review and a rescue to the usual route when no other is named for them", () => {
    const one = PolicySchema.parse({ routes });
    expect([reviewerOf(one), routeOf(one, RESCUED)]).toEqual([routes.implement, routes.implement]);

    const strong = { runtime: "claude", model: "the-strongest" };
    const other = { runtime: "scripted" };
    const three = PolicySchema.parse({ routes: { ...routes, review: other, rescue: strong } });
    expect([reviewerOf(three), routeOf(three, RESCUED), routeOf(three, USUAL)]).toEqual([
      other,
      strong,
      routes.implement,
    ]);
  });

  it("sends a proposal to whoever plans, and so to the usual route, when no route is named for it", () => {
    const planner = { runtime: "claude", model: "planner" };
    const proposer = { runtime: "claude", model: "proposer" };
    expect(proposerOf(PolicySchema.parse({ routes }))).toEqual(routes.implement);
    expect(proposerOf(PolicySchema.parse({ routes: { ...routes, plan: planner } }))).toEqual(planner);
    const named = PolicySchema.parse({ routes: { ...routes, plan: planner, propose: proposer } });
    expect(proposerOf(named)).toEqual(proposer);
  });

  it("sends an interview to whoever plans, and so to the usual route, when no route is named for it", () => {
    const planner = { runtime: "claude", model: "planner" };
    const interviewer = { runtime: "claude", model: "interviewer" };
    expect(interviewerOf(PolicySchema.parse({ routes }))).toEqual(routes.implement);
    expect(interviewerOf(PolicySchema.parse({ routes: { ...routes, plan: planner } }))).toEqual(planner);
    const named = PolicySchema.parse({ routes: { ...routes, plan: planner, interview: interviewer } });
    expect(interviewerOf(named)).toEqual(interviewer);
  });

  it("reads a policy that names nobody for an interview with no such route, as before there was one", () => {
    const written = { ...routes, plan: { runtime: "claude" }, propose: { runtime: "claude" } };
    expect(PolicySchema.parse({ routes: written }).routes).toStrictEqual({ ...written, compete: [] });
  });

  it("sends a run to the contender that the stream was handed to, whether it was rescued before or not", () => {
    const [first, second] = [
      { runtime: "claude", model: "another" },
      { runtime: "scripted", model: "a-third" },
    ];
    const strong = { runtime: "claude", model: "the-strongest" };
    const policy = PolicySchema.parse({ routes: { ...routes, rescue: strong, compete: [first, second] } });
    expect(routeOf(policy, { rescued: false, contender: 0 })).toEqual(first);
    expect(routeOf(policy, { rescued: true, contender: 1 })).toEqual(second);
  });

  it("sends a run back to whoever had the stream when the policy no longer names its contender", () => {
    const strong = { runtime: "claude", model: "the-strongest" };
    const policy = PolicySchema.parse({ routes: { ...routes, rescue: strong } });
    expect(routeOf(policy, { rescued: true, contender: 0 })).toEqual(strong);
    expect(routeOf(policy, { rescued: false, contender: 0 })).toEqual(routes.implement);
  });

  it("refuses a review with no round, and a tier that does not exist", () => {
    const refuses = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(false);
    refuses({ review: { maxRounds: 0 } });
    refuses({ review: { fromTier: "T4" } });
    refuses({ risk: { autonomy: "high" } });
    refuses({ routes: { ...routes, reviewer: { runtime: "scripted" } } });
  });
});
