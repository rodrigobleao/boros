import { describe, expect, it } from "vitest";
import { EffectSchema } from "../../effects/effects.ts";
import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "../../plan/run.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";

const COMMIT = "a".repeat(40);
const ROUTE = { runtime: "claude" };

const refusalOf = (detail: string) => ({ gate: "mutation", detail });
const changeRefused = (detail: string) => ({ kind: "change_refused", ...refusalOf(detail) });

const isCommandRead = (command: object) => StreamCommandSchema.safeParse(command).success;
const isEventRead = (event: object) => StreamEventSchema.safeParse(event).success;
const isEffectRead = (effect: object) => EffectSchema.safeParse(effect).success;

describe("the detail of a refusal", () => {
  it.each([
    {
      where: "the report of a round",
      isRead: (detail: string) =>
        isCommandRead({ type: "ReportGates", ask: 1, outcome: { kind: "failed", ...refusalOf(detail) } }),
    },
    {
      where: "the report of the trunk",
      isRead: (detail: string) =>
        isCommandRead({
          type: "ReportTrunk",
          commit: COMMIT,
          reading: 1,
          outcome: { kind: "refused", ...refusalOf(detail) },
        }),
    },
    {
      where: "the event of a refused change",
      isRead: (detail: string) =>
        isEventRead({ type: "GatesFailed", purpose: "change", ...refusalOf(detail) }),
    },
    {
      where: "the event of a change that is asked about again",
      isRead: (detail: string) =>
        isEventRead({ type: "GatesAskedAgain", purpose: "change", ...refusalOf(detail) }),
    },
    {
      where: "the event of a trunk that is asked about again",
      isRead: (detail: string) => isEventRead({ type: "TrunkAskedAgain", ...refusalOf(detail) }),
    },
    {
      where: "the event of a red trunk",
      isRead: (detail: string) => isEventRead({ type: "TrunkFailed", ...refusalOf(detail) }),
    },
    {
      where: "the order of the run that answers it",
      isRead: (detail: string) =>
        isEffectRead({
          kind: "ExecuteRun",
          ask: 2,
          step: 0,
          attempt: 2,
          title: "Pay with a gift card",
          instructions: "Take the total of an order from the balance.",
          intent: "Let a customer pay with a gift card.",
          steps: 1,
          route: ROUTE,
          continues: { interrupted: false, feedback: changeRefused(detail) },
        }),
    },
    {
      where: "the order of the review of a change that was refused once",
      isRead: (detail: string) =>
        isEffectRead({
          kind: "ReviewChange",
          ask: 3,
          head: COMMIT,
          round: 1,
          tier: "T1",
          route: ROUTE,
          intent: "Let a customer pay with a gift card.",
          steps: [{ title: "Pay with a gift card" }],
          flaked: refusalOf(detail),
        }),
    },
  ])(
    "is read in $where when it is as long as the checks at the remote may tell, and not one character longer",
    ({ isRead }) => {
      expect(isRead("")).toBe(true);
      expect(isRead("x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS))).toBe(true);
      expect(isRead("x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS + 1))).toBe(false);
    },
  );

  it("is still read when it is 6,000 characters long, as a log may hold it", () => {
    expect(isEventRead({ type: "GatesFailed", purpose: "change", ...refusalOf("x".repeat(6_000)) })).toBe(
      true,
    );
    expect(isEventRead({ type: "TrunkFailed", ...refusalOf("x".repeat(6_000)) })).toBe(true);
  });
});
