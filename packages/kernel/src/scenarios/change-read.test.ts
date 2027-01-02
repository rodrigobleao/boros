import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ChangeRead } from "../plan/change-read.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { choices, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  changed,
  noVerdict,
  ONE_STEP,
  passed,
  planned,
  ran,
  rejected,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, commitNumber, usageAt, walk } from "../testing/walk.ts";

const WHOLE: ChangeRead = { kind: "whole" };
const SINCE_APPROVAL: ChangeRead = { kind: "since_approval", approved: commitNumber(3) };
const JOINED_PLACES: ChangeRead = { kind: "joined_places" };
const READINGS = [WHOLE, SINCE_APPROVAL, JOINED_PLACES];

const putOff = { ...approved, outcome: { kind: "postponed", until: 1_766_707_000_000, why: "no quota" } };
const calledInvalid = { ...approved, outcome: { kind: "invalid_request", why: "no text" } };

function firstEventAfterReview(report: object): StreamEvent | undefined {
  const reviewing = told(
    TEST_POLICY,
    planned(TEST_POLICY, ONE_STEP),
    start,
    ran,
    passed,
    sealed,
    changed(),
  ).after;
  expect(reviewing.status).toBe("reviewing");
  return told(TEST_POLICY, reviewing, report).events[0];
}

const ENDED = [
  ["ReviewPassed", approved, {}],
  ["ReviewRejected", rejected, { findings: rejected.outcome.findings }],
  ["ReviewFailed", noVerdict, { why: "nothing" }],
] as const;

describe("which reading a review was", () => {
  it.each(ENDED)(
    "is in %s as the report says it, and is absent when the report is silent",
    (type, report, own) => {
      const withoutReading = { type, round: 1, ...own, usage: usageAt(1) };
      expect(firstEventAfterReview(report)).toStrictEqual(withoutReading);
      for (const changeRead of READINGS) {
        expect(firstEventAfterReview({ ...report, changeRead })).toStrictEqual({
          ...withoutReading,
          changeRead,
        });
      }
    },
  );

  it.each(ENDED)("is said by %s beside a round that is a whole number from one up", (type, _report, own) => {
    const isRead = (round: number) =>
      StreamEventSchema.safeParse({ type, round, ...own, changeRead: WHOLE, usage: usageAt(1) }).success;
    expect([1, 2, 0, 1.5].map(isRead)).toEqual([true, true, false, false]);
  });

  it.each([
    ["ReviewPostponed", putOff],
    ["RequestCalledInvalid", calledInvalid],
  ])("is not in %s, whatever the report says", (type, report) => {
    const event = firstEventAfterReview({ ...report, changeRead: SINCE_APPROVAL });
    expect(event?.type).toBe(type);
    expect(event).not.toHaveProperty("changeRead");
  });

  it("changes nothing that is decided, and no state holds it", async () => {
    const read = (command: StreamCommand, changeRead: ChangeRead) =>
      StreamCommandSchema.parse({ ...command, changeRead });
    await fc.assert(
      fc.property(plan, policy, choices, fc.constantFrom(...READINGS), (steps, limits, picks, changeRead) => {
        const reviews = walk(steps, limits, picks, true).filter(
          ({ command }) => command.type === "ReportReview",
        );
        for (const { before, command, events, after } of reviews) {
          const withReading = apply(before, read(command, changeRead), limits);
          const withoutField = withReading.events.map((event) => {
            const { changeRead: _, ...rest } = { changeRead: undefined, ...event };
            return rest;
          });
          expect(withoutField).toStrictEqual(events);
          expect(withReading.after).toStrictEqual(after);
        }
      }),
    );
  });
});
