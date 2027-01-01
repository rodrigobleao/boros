import { describe, expect, it } from "vitest";
import { EffectSchema } from "../effects/effects.ts";
import { evolve } from "../evolve/evolve.ts";
import { StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { awaitingBothRounds, toldBy } from "../testing/both-rounds.ts";
import { LIMITS_WITH_REVIEW, movedIn, oneStep } from "../testing/movement.ts";
import {
  approved,
  changed,
  checkingWholeChange,
  gatesNext,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  planned,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  reviewing,
  sealed,
  sealedWithChecksNext,
  start,
  tellUpToEntryGates,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";

const LIMITS = LIMITS_WITH_REVIEW;
const REFUSAL = { gate: "tests", detail: "1 failed" };

function expectInconsistentAfter(state: StreamState, body: object): void {
  const event = StreamEventSchema.parse(body);
  const inconsistent = { status: "inconsistent", event: event.type, previous: state.status };
  expect(evolve(state, event)).toEqual(inconsistent);
}

describe("a log that says something of the last gates before the trunk", () => {
  const integrating = told(LIMITS, reviewing(LIMITS), approved).after;
  const reverifying = told(LIMITS, integrating, rebasedAs(commitNumber(8))).after;
  const verifying = told(LIMITS, planned(LIMITS), start, ran).after;
  const notOnItsWayIn = [verifying, checkingWholeChange(), reviewing()];
  const elsewhere = [reverifying, ...notOnItsWayIn];
  const rounds = [
    { type: "GatesPassed" },
    { type: "GatesFailed", ...REFUSAL },
    { type: "GatesAskedAgain", ...REFUSAL },
    { type: "GatesCouldNotRun", ...REFUSAL },
  ];

  it.each(rounds)("is inconsistent where $type tells of a round that no stream awaits", (round) => {
    for (const state of [integrating, ...elsewhere]) {
      expectInconsistentAfter(state, { ...round, purpose: "entry" });
    }
    for (const purpose of ["step", "change", "integration"]) {
      expectInconsistentAfter(tellUpToEntryGates(), { ...round, purpose });
    }
  });

  it("is inconsistent where they are awaited beside checks twice, or tell of a round that ended there", () => {
    const both = awaitingBothRounds();
    expectInconsistentAfter(both, { type: "EntryGatesAwaited" });
    const unheldPassed = toldBy("unheld gates", TEST_POLICY, both, passed).after;
    for (const round of rounds) expectInconsistentAfter(unheldPassed, { ...round, purpose: "entry" });
    expectInconsistentAfter(unheldPassed, { type: "EntryGatesAwaited" });
  });

  it("is inconsistent where they are awaited by a stream that is not at the trunk", () => {
    for (const state of [...elsewhere, tellUpToEntryGates()]) {
      expectInconsistentAfter(state, { type: "EntryGatesAwaited" });
    }
  });

  it("is inconsistent where a stream that is not on its way into the trunk was put on top of it", () => {
    const body = { type: "StreamRebased", head: commitNumber(9) };
    for (const state of notOnItsWayIn) expectInconsistentAfter(state, body);
    const unheldPassed = toldBy("unheld gates", TEST_POLICY, awaitingBothRounds(), passed).after;
    for (const state of [integrating, reverifying, unheldPassed, tellUpToEntryGates()]) {
      const after = evolve(state, StreamEventSchema.parse(body));
      expect(after).toMatchObject({ status: "reverifying", head: commitNumber(9), awaits: "gates" });
      expect(after).not.toHaveProperty("unheld");
    }
  });

  it("never says that the checks at the remote are next for them, since they run on this machine alone", () => {
    const [awaited, asked] = [
      { type: "ChecksAwaited", purpose: "entry" },
      { kind: "AwaitChecks", purpose: "entry", ask: 4 },
    ];
    expect(StreamEventSchema.safeParse(awaited).success).toBe(false);
    expect(StreamEventSchema.safeParse({ ...awaited, purpose: "integration" }).success).toBe(true);
    expect(EffectSchema.safeParse(asked).success).toBe(false);
    expect(EffectSchema.safeParse({ ...asked, purpose: "integration" }).success).toBe(true);
    expect(EffectSchema.safeParse({ ...asked, kind: "RunGates" }).success).toBe(true);
  });
});

describe("a check that refused the work at its last gates before the trunk", () => {
  const written = [start, ran, passed, sealed, changed(), approved];
  const refused = [...written, gatesNext, refusedAtOnceBy("tests")];
  const checkedWhole = [start, ran, passedHere, passed, sealedWithChecksNext, passed, changed(), approved];
  const rebased = [rebasedAs(commitNumber(8)), passedHere, passed];
  const refusedAtStep = [start, ran, refusedAtOnceBy("tests")];
  const checksAfter = (...commands: object[]) => movedIn(told(LIMITS, oneStep(), ...commands).after).checks;

  it.each([
    ["none by the gates of the repair", [...refused, ...written], []],
    ["none by the checks at the remote", [...refused, ...checkedWhole], []],
    ["none by the gates and the checks on top of the trunk", [...refused, ...checkedWhole, ...rebased], []],
    ["one by the same round", [...refused, ...written, gatesNext, passed], ["tests"]],
    ["none by the gates that refused it once more since", [...refused, ...refusedAtStep, ...written], []],
    [
      "one by the same round after that",
      [...refused, ...refusedAtStep, ...written, gatesNext, passed],
      ["tests"],
    ],
    [
      "each by the round that refused it",
      [...refused, start, ran, refusedAtOnceBy("types"), ...written],
      ["types"],
    ],
  ])("is counted as passed: %s", (_what, commands, expected) => {
    expect(checksAfter(...commands)).toEqual(expected);
  });

  it("is counted as passed by the same round beside the checks at the remote, and not by those", () => {
    const onTop = [...refused, ...written, rebasedAs(commitNumber(8)), passedHereWithEntryGatesNext];
    const both = told(LIMITS, oneStep(), ...onTop).after;
    expect(movedIn(toldBy("checks", LIMITS, both, passed).after).checks).toEqual([]);
    expect(movedIn(toldBy("unheld gates", LIMITS, both, passed).after).checks).toEqual(["tests"]);
  });

  it("does not have a refusal of the checks at the remote counted as passed", () => {
    const refusedAtRemote = [start, ran, passed, sealedWithChecksNext, refusedAtOnceBy("static")];
    const provedAtEntry = [...refusedAtRemote, ...written, gatesNext, passed];
    expect(checksAfter(...provedAtEntry)).toEqual([]);
    expect(checksAfter(...provedAtEntry, ...rebased)).toEqual(["static"]);
  });
});
