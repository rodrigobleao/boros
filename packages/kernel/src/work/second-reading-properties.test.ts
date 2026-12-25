import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { letsIn } from "../testing/telling.ts";
import { answers, apply, lastState, type Turn, walk } from "../testing/walk.ts";
import { effectsAfter } from "./effects.ts";
import type { StreamEvent } from "./events.ts";
import type { Tier } from "./risk.ts";
import { isSameRoute, type Route } from "./run.ts";
import { isWaitingForDefectsReport, isWaitingForSecondReading, type StreamState } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const WALKS_THAT_REACH_EACH_ENDING = 1_000;

const EVERY_ANSWER_KIND = ["no_defect_found", "defects_found", "no_verdict"];

function eventsOf(turns: readonly Turn[]): StreamEvent[] {
  return turns.flatMap(({ events }) => events);
}

function answerWhatWaits(turns: readonly Turn[], isWaiting: (state: StreamState) => boolean, limits: Policy) {
  const state = lastState(turns);
  const [answer] = isWaiting(state) ? answers(state, turns.length) : [];
  return answer === undefined ? [...turns] : [...turns, apply(state, answer, limits)];
}

function walkUntilRead(...[steps, limits, picks]: Parameters<typeof walk>): Turn[] {
  const turns = answerWhatWaits(walk(steps, limits, picks, true), isWaitingForSecondReading, limits);
  return answerWhatWaits(turns, isWaitingForDefectsReport, limits);
}

function readOf(events: readonly StreamEvent[]) {
  let tier: Tier | undefined;
  let wasLetIn = false;
  let reviewer: Route | undefined;
  const reviewers: Route[] = [];
  for (const event of events) {
    if (event.type === "ChangeAssessed") {
      tier = event.tier;
      wasLetIn = false;
      reviewer = event.reviewer;
    }
    if (letsIn(event)) wasLetIn = true;
    if (event.type === "ReviewPostponed") reviewer = event.movesTo?.route ?? reviewer;
    const answered = ["ReviewPassed", "ReviewRejected", "ReviewFailed"].includes(event.type);
    if (answered && reviewer !== undefined) reviewers.push(reviewer);
  }
  return { tier, wasLetIn, reviewers };
}

function isOwedReading(events: readonly StreamEvent[], limits: Policy): boolean {
  const { tier, wasLetIn } = readOf(events);
  const isMerged = events.some(({ type }) => type === "StreamMerged");
  return isMerged && !wasLetIn && tier !== undefined && limits.secondReading.tiers.includes(tier);
}

function verdictsRecordedIn(events: readonly StreamEvent[]): string[] {
  return events.flatMap((event) => (event.type === "SecondReadingRecorded" ? [event.verdict.kind] : []));
}

function isDefectsReport({ type }: StreamEvent): boolean {
  return type === "DefectsReported";
}

function isAskingToReportDefects({ before, events }: Turn): boolean {
  return effectsAfter(before, events).effects.some(({ kind }) => kind === "ReportDefects");
}

function isRefusedOnceCounted(turns: readonly Turn[], counted: Turn, limits: Policy): boolean {
  const since = turns.slice(turns.indexOf(counted));
  return since.every(({ after }) => apply(after, counted.command, limits).events.length === 0);
}

describe("the second reading of a change, whatever is asked of its stream and in whatever order", () => {
  it("every stream of a named tier that merged by itself gets exactly one recorded second reading, and none other does", async () => {
    const seen = { owed: 0, letIn: 0, ofTierNotNamed: 0, notMerged: 0 };
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const events = eventsOf(walkUntilRead(steps, limits, picks, true));
        const recorded = events.filter(({ type }) => type === "SecondReadingRecorded");
        const isOwed = isOwedReading(events, limits);
        expect(recorded).toHaveLength(isOwed ? 1 : 0);
        const asked = events.filter(({ type }) => type === "SecondReadingAsked");
        expect(asked.length).toBeLessThanOrEqual(recorded.length);
        if (isOwed) seen.owed += 1;
        else if (!events.some(({ type }) => type === "StreamMerged")) seen.notMerged += 1;
        else if (readOf(events).wasLetIn) seen.letIn += 1;
        else seen.ofTierNotNamed += 1;
      }),
      { numRuns: WALKS_THAT_REACH_EACH_ENDING },
    );
    for (const [ending, times] of Object.entries(seen)) expect(times, ending).toBeGreaterThan(0);
  });

  it("no second reading ever uses a route that reviewed the change, in any round or in place of a held one", async () => {
    let readAfterReview = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walkUntilRead(steps, limits, picks, true);
        const { reviewers } = readOf(eventsOf(turns));
        for (const { before, events } of turns) {
          for (const effect of effectsAfter(before, events).effects) {
            if (effect.kind !== "ReadMergedChange") continue;
            expect(reviewers.filter((reviewer) => isSameRoute(reviewer, effect.route))).toEqual([]);
            readAfterReview += reviewers.length;
          }
        }
      }),
      { numRuns: WALKS_THAT_REACH_EACH_ENDING },
    );
    expect(readAfterReview).toBeGreaterThan(0);
  });

  it("a report of a second reading counts once, and one of a stream that asked none never does", async () => {
    const verdicts = new Set<string>();
    let refusedOfStreamThatAskedNone = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walkUntilRead(steps, limits, picks, true);
        const told = turns.filter(({ command }) => command.type === "ReportSecondReading");
        const counted = told.filter(({ events }) => events.length > 0);
        refusedOfStreamThatAskedNone += told.length - counted.length;
        for (const turn of counted) {
          expect(isWaitingForSecondReading(turn.before)).toBe(true);
          expect(isRefusedOnceCounted(turns, turn, limits)).toBe(true);
          for (const verdict of verdictsRecordedIn(turn.events)) verdicts.add(verdict);
        }
      }),
      { numRuns: WALKS_THAT_REACH_EACH_ENDING },
    );
    expect(refusedOfStreamThatAskedNone).toBeGreaterThan(0);
    expect([...verdicts].sort()).toEqual([...EVERY_ANSWER_KIND].sort());
  });

  it("a reading with defects leads to exactly one recorded report of them, and a reading without defects to none", async () => {
    const verdictsSeen = new Set<string>();
    const reportedAs = new Set<string>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walkUntilRead(steps, limits, picks, true);
        const [verdict] = verdictsRecordedIn(eventsOf(turns));
        const reports = turns.filter(({ events }) => events.some(isDefectsReport));
        const owed = verdict === "defects_found" ? 1 : 0;
        expect(eventsOf(turns).filter(isDefectsReport)).toHaveLength(owed);
        expect(turns.filter(isAskingToReportDefects)).toHaveLength(owed);
        for (const turn of reports) expect(isRefusedOnceCounted(turns, turn, limits)).toBe(true);
        for (const { command } of reports) reportedAs.add(command.type);
        verdictsSeen.add(verdict ?? "not read");
      }),
      { numRuns: WALKS_THAT_REACH_EACH_ENDING },
    );
    expect([...verdictsSeen]).toEqual(
      expect.arrayContaining(["defects_found", "no_defect_found", "not read"]),
    );
    expect(reportedAs).toContain("ReportDefectsTaken");
  });
});
