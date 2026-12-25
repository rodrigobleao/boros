import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { isOpen } from "../scheduling/open.ts";
import { holdsOf, nextRelease, placesHeld } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import {
  addressed,
  approved,
  authorize,
  cancel,
  changed,
  clashed,
  effectsOfTurn,
  NAMED_CHANGES,
  noVerdict,
  ONE_STEP,
  passed,
  ran,
  rebasedAs,
  rejected,
  resume,
  reviewing,
  SEALED,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, commitNumber, instantAt, usageAt } from "../testing/walk.ts";
import { StreamCommandSchema } from "./commands.ts";
import { decide } from "./decide.ts";
import { EffectSchema } from "./effects.ts";
import { evolve } from "./evolve.ts";
import { ABSENT, isInFlight, isUnfinished, type StreamState, wantsPlace } from "./state.ts";

const { secret, manifest } = NAMED_CHANGES;
const opus = { runtime: "claude", model: "opus" };
const sonnet = { runtime: "claude", model: "sonnet" };
const codex = { runtime: "codex", model: "reader" };

const LIMITS = PolicySchema.parse({
  routes: { implement: sonnet, review: { ...opus, whileHeld: sonnet } },
  risk: { autonomy: "T3" },
  secondReading: { tiers: ["T3"], route: opus },
});
const WITH_THIRD_ROUTE = PolicySchema.parse({ ...LIMITS, routes: { ...LIMITS.routes, plan: codex } });
const ASKING_FOR_THE_OWNER = PolicySchema.parse({ ...WITH_THIRD_ROUTE, risk: { autonomy: "T2" } });

const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: SEALED } };
const usage = usageAt(1);
const readAs = (outcome: object) => ({ type: "ReportSecondReading", ask: 0, outcome, usage });
const noDefect = readAs({ kind: "no_defect_found" });
const outOfQuota = { kind: "postponed", until: instantAt(60), why: "out of quota" };
const stream = StreamIdSchema.parse("stream-1");

const TRUNK_READING = { kind: "ReadTrunk", commit: SEALED, reading: 1 };
const IN_TRUNK = { status: "merged", commit: SEALED, trunk: { kind: "asked", reading: 1 } };
function mergedAndRead(limits = LIMITS): StreamState {
  return told(limits, reviewing(limits, secret), approved, merged).after;
}

describe("a change of a named tier that enters the trunk by itself", () => {
  it("is asked to be read again as it merges, by the route that did not review it, and its end is announced once", () => {
    const turn = told(LIMITS, reviewing(LIMITS, secret), approved, merged);

    expect(turn.events).toStrictEqual([
      { type: "SecondReadingAsked", head: SEALED, tier: "T3", route: sonnet },
      { type: "StreamMerged", commit: SEALED },
    ]);
    const reading = {
      kind: "ReadMergedChange",
      head: SEALED,
      commit: SEALED,
      tier: "T3",
      route: sonnet,
      intent: "a request",
      steps: ONE_STEP.map(({ title, instructions }) => ({ title, instructions })),
      assumptions: [],
      ask: askOf(turn.before) + 1,
    };
    expect(effectsOfTurn(turn)).toStrictEqual([
      { kind: "Announce", ending: "merged" },
      reading,
      TRUNK_READING,
    ]);
    expect(EffectSchema.parse(reading)).toStrictEqual(reading);
  });

  it("names the commit that the trunk holds and the commit that was verified, and what its planner took for granted", () => {
    const opened = told(LIMITS, ABSENT, { type: "OpenStream", intent: "a request" }, start, {
      type: "ReportPlan",
      ask: 0,
      outcome: { kind: "planned", plan: ONE_STEP, assumptions: ["The price is in cents."] },
      usage,
    }).after;
    const entering = told(LIMITS, opened, start, ran, passed, sealed, changed(secret), approved).after;
    const inTrunk = { ...merged, outcome: { kind: "merged", commit: commitNumber(9) } };

    expect(effectsOfTurn(told(LIMITS, entering, inTrunk))).toContainEqual(
      expect.objectContaining({
        kind: "ReadMergedChange",
        head: SEALED,
        commit: commitNumber(9),
        assumptions: ["The price is in cents."],
      }),
    );
  });

  it("stays merged while its reading is asked, open, in flight and with no work ahead, and holds a place", () => {
    const state = mergedAndRead();

    expect(state).toMatchObject({ status: "merged", commit: SEALED });
    expect(isOpen(state)).toBe(true);
    expect(isInFlight(state)).toBe(true);
    expect(isUnfinished(state)).toBe(false);
    expect(wantsPlace(state, instantAt(0))).toBe(true);
    expect(placesHeld([{ id: stream, state }], LIMITS, instantAt(0), new Set())).toEqual([stream]);
  });

  it.each([cancel, resume, authorize, start])(
    "is not moved by $type while its reading is asked",
    (command) => {
      const state = mergedAndRead();
      expect(decide(state, addressed(state, command), LIMITS)).toStrictEqual({
        ok: false,
        refusal: { reason: "unexpected_command", status: "merged" },
      });
    },
  );

  it.each([{ kind: "no_defect_found" }, { kind: "no_verdict", why: "nothing" }])(
    "records the verdict $kind once, and is then a merged stream like any other",
    (verdict) => {
      const turn = told(LIMITS, mergedAndRead(), readAs(verdict));

      expect(turn.events).toStrictEqual([{ type: "SecondReadingRecorded", verdict, usage }]);
      expect(turn.after).toStrictEqual(IN_TRUNK);
      expect(effectsOfTurn(turn)).toEqual([]);
      expect(isOpen(turn.after)).toBe(false);
      expect(wantsPlace(turn.after, instantAt(0))).toBe(false);
      expect(decide(turn.after, turn.command, LIMITS)).toStrictEqual({
        ok: false,
        refusal: { reason: "stale_report", status: "merged" },
      });
    },
  );

  it("records a reading with no verdict, and why, when the reading could not be carried out", () => {
    const turn = told(LIMITS, mergedAndRead(), { type: "ReportEffectFailure", ask: 0, why: "no repository" });

    const verdict = { kind: "no_verdict", why: "no repository" };
    expect(turn.events).toStrictEqual([{ type: "SecondReadingRecorded", verdict }]);
    expect(turn.after).toStrictEqual(IN_TRUNK);
    expect(effectsOfTurn(turn)).toEqual([]);
  });

  it("refuses a report of another kind that names the ask of its reading", () => {
    const state = mergedAndRead();
    expect(decide(state, addressed(state, approved), LIMITS)).toMatchObject({
      refusal: { reason: "stale_report", status: "merged" },
    });
  });

  it("refuses a report of a reading while it is still on its way to the trunk", () => {
    const state = told(LIMITS, reviewing(LIMITS, secret), approved).after;
    expect(decide(state, addressed(state, noDefect), LIMITS)).toMatchObject({
      refusal: { reason: "stale_report", status: "integrating" },
    });
  });
});

describe("a second reading whose runtime is on hold", () => {
  it("waits for the instant of the hold on the same route, tells the scheduler of it, and still counts none", () => {
    const refused = readAs({ ...outOfQuota, model: "sonnet" });
    const turn = told(LIMITS, mergedAndRead(), refused);

    const hold = { runtime: "claude", model: "sonnet", until: instantAt(60), why: "out of quota" };
    expect(turn.events).toStrictEqual([{ type: "SecondReadingPostponed", ...hold, usage }]);
    expect(effectsOfTurn(turn)).toEqual([
      expect.objectContaining({
        kind: "ReadMergedChange",
        route: sonnet,
        notBefore: instantAt(60),
        ask: askOf(turn.before) + 1,
      }),
    ]);
    const snapshots = [{ id: stream, state: turn.after }];
    expect(holdsOf(snapshots).get("claude")?.get("sonnet")).toBe(instantAt(60));
    expect(nextRelease(snapshots, instantAt(0))).toBe(instantAt(60));
    expect(wantsPlace(turn.after, instantAt(59))).toBe(false);
    expect(wantsPlace(turn.after, instantAt(60))).toBe(true);
    expect(told(LIMITS, turn.after, noDefect).events).toHaveLength(1);
  });

  it("goes to no route that the policy names to use while its own is held", () => {
    const readByOpus = PolicySchema.parse({
      ...LIMITS,
      routes: { implement: { ...opus, whileHeld: codex }, review: sonnet },
      secondReading: { tiers: ["T3"], route: opus },
    });
    const turn = told(readByOpus, mergedAndRead(readByOpus), readAs(outOfQuota));
    expect(effectsOfTurn(turn)).toEqual([
      expect.objectContaining({ kind: "ReadMergedChange", route: opus, notBefore: instantAt(60) }),
    ]);
  });
});

describe("the route of a second reading", () => {
  const putOff = { type: "ReportReview", ask: 0, outcome: { ...outOfQuota, model: "opus" }, usage };

  it("is not the one that a held review was moved to, and may be the held one, which read nothing", () => {
    const turn = told(LIMITS, reviewing(LIMITS, secret), putOff, approved, merged);
    expect(turn.events).toContainEqual(expect.objectContaining({ type: "SecondReadingAsked", route: opus }));
  });

  it.each([
    ["rejected it", rejected],
    ["ended without a verdict", noVerdict],
  ])(
    "is not one that %s in an earlier round, and with none left the reading is recorded at once",
    (_what, first) => {
      const readAgain = first === rejected ? [start, ran, passed, sealed, changed(secret)] : [];
      const turn = told(LIMITS, reviewing(LIMITS, secret), first, ...readAgain, putOff, approved, merged);

      expect(turn.events).toStrictEqual([
        { type: "SecondReadingRecorded", verdict: { kind: "no_other_route" } },
        { type: "StreamMerged", commit: SEALED },
      ]);
      expect(turn.after).toStrictEqual(IN_TRUNK);
      expect(effectsOfTurn(turn)).toStrictEqual([{ kind: "Announce", ending: "merged" }, TRUNK_READING]);
      const late = StreamCommandSchema.parse({ ...noDefect, ask: askOf(turn.before) });
      expect(decide(turn.after, late, LIMITS)).toMatchObject({ refusal: { reason: "stale_report" } });
    },
  );
});

describe("a change that is read once", () => {
  const typesOf = (events: readonly { readonly type: string }[]) => events.map(({ type }) => type);

  it("is one of a tier that the policy does not name", () => {
    const turn = told(LIMITS, reviewing(LIMITS, manifest), approved, merged);
    expect(typesOf(turn.events)).toEqual(["StreamMerged"]);
    expect(turn.after).toStrictEqual(IN_TRUNK);
  });

  it("is one that whoever answers for the work let in, also by a log that does not say what was let in", () => {
    const waiting = told(ASKING_FOR_THE_OWNER, reviewing(ASKING_FOR_THE_OWNER, secret), approved).after;
    const letInNow = told(ASKING_FOR_THE_OWNER, waiting, authorize, merged);
    expect(typesOf(letInNow.events)).toEqual(["StreamMerged"]);
    const letInBefore = evolve(waiting, { type: "StreamAuthorized", head: SEALED });
    expect(typesOf(told(ASKING_FOR_THE_OWNER, letInBefore, merged).events)).toEqual(["StreamMerged"]);
  });

  it("is the repair of one that was let in, which entered under the same word", () => {
    const waiting = told(ASKING_FOR_THE_OWNER, reviewing(ASKING_FOR_THE_OWNER, secret), approved).after;
    const repair = [clashed, start, ran, passed, sealed, changed(secret), approved, merged];
    const turn = told(ASKING_FOR_THE_OWNER, waiting, authorize, ...repair);
    expect(typesOf(turn.events)).toEqual(["StreamMerged"]);
  });

  it("is not one that entered by itself after a word for an earlier state of it that it did not need", () => {
    const readFromT2 = PolicySchema.parse({ ...ASKING_FOR_THE_OWNER, secondReading: { tiers: ["T2"] } });
    const waiting = told(readFromT2, reviewing(readFromT2, secret), approved).after;
    const repair = [clashed, start, ran, passed, sealed, changed(manifest), approved, merged];
    const turn = told(readFromT2, waiting, authorize, ...repair);
    expect(typesOf(turn.events)).toEqual(["SecondReadingAsked", "StreamMerged"]);
  });
});

describe("a change of a named tier that the trunk moved under", () => {
  it("is asked to be read again only as it merges, at the commit that entered", () => {
    const rebased = told(LIMITS, reviewing(LIMITS, secret), approved, rebasedAs(commitNumber(8)), passed);
    expect(effectsOfTurn(rebased).map(({ kind }) => kind)).toEqual(["Integrate"]);
    expect(told(LIMITS, rebased.after, merged).events).toContainEqual(
      expect.objectContaining({ type: "SecondReadingAsked", head: commitNumber(8) }),
    );
  });
});
