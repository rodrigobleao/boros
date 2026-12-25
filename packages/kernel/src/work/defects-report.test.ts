import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { isOpen } from "../scheduling/open.ts";
import { placesHeld } from "../scheduling/schedule.ts";
import { ID_MAX_CHARS, StreamIdSchema } from "../shared/ids.ts";
import {
  addressed,
  approved,
  authorize,
  cancel,
  effectsOfTurn,
  NAMED_CHANGES,
  resume,
  reviewing,
  SEALED,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, FINDING, instantAt, usageAt } from "../testing/walk.ts";
import { StreamCommandSchema } from "./commands.ts";
import { decide } from "./decide.ts";
import { EffectSchema } from "./effects.ts";
import { StreamEventSchema } from "./events.ts";
import { MAX_SUMMARY_CHARS } from "./plan.ts";
import { isInFlight, isUnfinished, type StreamState, wantsPlace } from "./state.ts";

const opus = { runtime: "claude", model: "opus" };
const sonnet = { runtime: "claude", model: "sonnet" };
const LIMITS = PolicySchema.parse({
  routes: { implement: sonnet, review: opus },
  risk: { autonomy: "T3" },
  secondReading: { tiers: ["T3"] },
});

const usage = usageAt(1);
const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: SEALED } };
const read = (outcome: object) => ({ type: "ReportSecondReading", ask: 0, outcome, usage });
const foundDefects = read({ kind: "defects_found", findings: [FINDING] });
const taken = (outcome: object) => ({ type: "ReportDefectsTaken", ask: 0, outcome });
const nowhere = taken({ kind: "nowhere" });

const IN_TRUNK = { status: "merged", commit: SEALED, trunk: { kind: "asked", reading: 1 } };
const waitingForReading = told(LIMITS, reviewing(LIMITS, NAMED_CHANGES.secret), approved, merged).after;
const readTurn = told(LIMITS, waitingForReading, foundDefects);
const waitingForReport = readTurn.after;

const refusalOf = (state: StreamState, command: object) => decide(state, addressed(state, command), LIMITS);

describe("a second reading that found defects", () => {
  it("is recorded, and asks once to report them, with who read what, under a number of its own", () => {
    const verdict = { kind: "defects_found", findings: [FINDING] };
    expect(readTurn.events).toStrictEqual([{ type: "SecondReadingRecorded", verdict, usage }]);
    const effect = {
      kind: "ReportDefects",
      commit: SEALED,
      tier: "T3",
      readBy: sonnet,
      findings: [FINDING],
      ask: askOf(waitingForReading) + 1,
    };
    expect(effectsOfTurn(readTurn)).toStrictEqual([effect]);
    expect(EffectSchema.parse(effect)).toStrictEqual(effect);
  });

  it("leaves its stream merged, open and in flight until they are reported, with no work ahead and in no place", () => {
    expect(waitingForReport).toMatchObject({ status: "merged", commit: SEALED });
    expect(isOpen(waitingForReport)).toBe(true);
    expect(isInFlight(waitingForReport)).toBe(true);
    expect(isUnfinished(waitingForReport)).toBe(false);
    expect(wantsPlace(waitingForReport, instantAt(0))).toBe(false);
    const snapshots = [{ id: StreamIdSchema.parse("stream-1"), state: waitingForReport }];
    expect(placesHeld(snapshots, LIMITS, instantAt(0), new Set())).toEqual([]);
  });

  it.each([cancel, resume, authorize, start])("is not moved by $type while they are reported", (command) => {
    expect(refusalOf(waitingForReport, command)).toStrictEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status: "merged" },
    });
  });

  it("takes no other verdict of its reading while they are reported, and no report of them before its reading ended", () => {
    const stale = { ok: false, refusal: { reason: "stale_report", status: "merged" } };
    expect(refusalOf(waitingForReport, foundDefects)).toStrictEqual(stale);
    expect(refusalOf(waitingForReading, nowhere)).toStrictEqual(stale);
  });
});

describe("the report of the defects of a second reading", () => {
  it.each([
    { kind: "issue", place: { address: "https://forge.test/shop/issues/9", number: 9 } },
    { kind: "request", stream: "mending" },
    { kind: "nowhere" },
  ])(
    "records once that they went to $kind, and the stream is then a merged one like any other",
    (outcome) => {
      const turn = told(LIMITS, waitingForReport, taken(outcome));

      expect(turn.events).toStrictEqual([{ type: "DefectsReported", report: outcome }]);
      expect(turn.after).toStrictEqual(IN_TRUNK);
      expect(effectsOfTurn(turn)).toEqual([]);
      expect(isOpen(turn.after)).toBe(false);
      expect(decide(turn.after, turn.command, LIMITS)).toStrictEqual({
        ok: false,
        refusal: { reason: "stale_report", status: "merged" },
      });
    },
  );

  it("records why they were not taken anywhere when that could not be carried out, and never parks the stream", () => {
    const turn = told(LIMITS, waitingForReport, {
      type: "ReportEffectFailure",
      ask: 0,
      why: "the forge is away",
    });
    const report = { kind: "failed", why: "the forge is away" };
    expect(turn.events).toStrictEqual([{ type: "DefectsReported", report }]);
    expect(turn.after).toStrictEqual(IN_TRUNK);
    expect(effectsOfTurn(turn)).toEqual([]);
  });

  it.each([
    { kind: "issue", place: { address: "file:///etc/hosts" } },
    { kind: "request", stream: "m".repeat(ID_MAX_CHARS + 1) },
    { kind: "elsewhere" },
  ])("is no report, and no event, when it names a wrong $kind", (outcome) => {
    expect(StreamCommandSchema.safeParse({ ...nowhere, ask: 1, outcome }).success).toBe(false);
    expect(StreamEventSchema.safeParse({ type: "DefectsReported", report: outcome }).success).toBe(false);
  });

  it("holds a reason as long as one may be and no longer, which only a failure to carry it out gives", () => {
    const failedFor = (chars: number) => ({ kind: "failed", why: "x".repeat(chars) });
    const isEvent = (report: object) =>
      StreamEventSchema.safeParse({ type: "DefectsReported", report }).success;
    expect(isEvent(failedFor(MAX_SUMMARY_CHARS))).toBe(true);
    expect(isEvent(failedFor(MAX_SUMMARY_CHARS + 1))).toBe(false);
    expect(StreamCommandSchema.safeParse({ ...nowhere, ask: 1, outcome: failedFor(1) }).success).toBe(false);
  });
});
