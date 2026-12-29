import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { EffectSchema, effectsAfter, effectsOf } from "../../effects/effects.ts";
import { evolve } from "../../evolve/evolve.ts";
import { commitId, passedTrunk, place, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, effectsOfTurn, mergedBeforeTrunkWasRead, reviewing, told } from "../../testing/telling.ts";
import { apply, commitNumber, type Turn, walk } from "../../testing/walk.ts";
import { type StreamCommand, StreamCommandSchema } from "../commands.ts";
import { type StreamEvent, StreamEventSchema } from "../events.ts";
import type { StreamState } from "../state.ts";
import { FIRST_READING, TRUNK_READINGS, type TrunkOutcome } from "../trunk.ts";

const refusal = fc.record({
  kind: fc.constant("refused" as const),
  gate: fc.constantFrom("tests", "lint", "build"),
  detail: fc.string({ maxLength: 60 }),
});
const unread = fc.record({ kind: fc.constant("unread" as const), why: fc.string({ maxLength: 60 }) });
const outcome: fc.Arbitrary<TrunkOutcome> = fc.oneof(passedTrunk, refusal, unread);
const REFUSED = { kind: "refused", gate: "tests", detail: "1 failed" } as const;
const reading = fc.integer({ min: FIRST_READING, max: TRUNK_READINGS });

function reportTrunkOutcome(state: StreamState, outcome: TrunkOutcome, named?: number): StreamCommand {
  if (state.status !== "merged") throw new Error(`The stream is ${state.status}, not merged.`);
  const current = state.trunk.kind === "asked" ? state.trunk.reading : FIRST_READING;
  return { type: "ReportTrunk", commit: state.commit, reading: named ?? current, outcome };
}

function tellEachTrunkOutcome(state: StreamState, outcomes: readonly TrunkOutcome[]): Turn[] {
  const turns: Turn[] = [];
  let now = state;
  for (const each of outcomes) {
    const turn = apply(now, reportTrunkOutcome(now, each), TEST_POLICY);
    expect(decide(now, turn.command, TEST_POLICY).ok).toBe(true);
    turns.push(turn);
    now = turn.after;
  }
  return turns;
}

function verdictOf(state: StreamState) {
  return state.status === "merged" && state.trunk.kind === "read" ? state.trunk.verdict : undefined;
}

const eventsOf = (turns: readonly Turn[]): StreamEvent["type"][] =>
  turns.flatMap((turn) => turn.events.map((event) => event.type));

describe("the trunk after a stream entered it", () => {
  it("is read at the commit that took the change, beside the notice that the stream is in it", async () => {
    await fc.assert(
      fc.property(commitId, (commit) => {
        const entered = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit } };
        const turn = told(TEST_POLICY, reviewing(), approved, entered);
        expect(turn.after).toMatchObject({ status: "merged", commit, trunk: { kind: "asked", reading: 1 } });
        expect(effectsOfTurn(turn)).toEqual([
          { kind: "Announce", ending: "merged" },
          { kind: "ReadTrunk", commit, reading: FIRST_READING },
        ]);
      }),
    );
  });

  it("is red when it was refused twice, and asked again after the first refusal", async () => {
    await fc.assert(
      fc.property(commitId, refusal, refusal, (commit, first, second) => {
        const [once, twice] = tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), [first, second]);
        if (!once || !twice) throw new Error("The trunk was not read twice.");
        expect(once.events).toEqual([{ type: "TrunkAskedAgain", gate: first.gate, detail: first.detail }]);
        expect(verdictOf(once.after)).toBeUndefined();
        expect(effectsAfter(once.before, once.events).effects).toEqual([
          { kind: "ReadTrunk", commit, reading: 2 },
        ]);
        expect(twice.events).toEqual([{ type: "TrunkFailed", gate: second.gate, detail: second.detail }]);
        expect(verdictOf(twice.after)).toBe("red");
        expect(effectsAfter(twice.before, twice.events).effects).toEqual([]);
      }),
    );
  });

  it("is green when it passed, at the first reading or after a refusal", async () => {
    await fc.assert(
      fc.property(commitId, fc.boolean(), refusal, (commit, refusedFirst, first) => {
        const outcomes: TrunkOutcome[] = [...(refusedFirst ? [first] : []), { kind: "passed" }];
        const turns = tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), outcomes);
        expect(eventsOf(turns).at(-1)).toBe("TrunkPassed");
        expect(verdictOf(turns.at(-1)?.after ?? mergedBeforeTrunkWasRead(commit))).toBe("green");
        expect(
          effectsAfter(turns.at(-1)?.before ?? mergedBeforeTrunkWasRead(), turns.at(-1)?.events ?? [])
            .effects,
        ).toEqual([]);
      }),
    );
  });

  it("keeps the earlier run it stands on as it was told, or no such field, and is green all the same", async () => {
    await fc.assert(
      fc.property(commitId, fc.array(refusal, { maxLength: 1 }), place, (commit, before, standsOn) => {
        const entered = mergedBeforeTrunkWasRead(commit);
        const ran = tellEachTrunkOutcome(entered, [...before, { kind: "passed" }]);
        const stood = tellEachTrunkOutcome(entered, [...before, { kind: "passed", standsOn }]);
        expect(ran.at(-1)?.events).toStrictEqual([{ type: "TrunkPassed" }]);
        expect(stood.at(-1)?.events).toStrictEqual([{ type: "TrunkPassed", standsOn }]);
        expect(verdictOf(stood.at(-1)?.after ?? entered)).toBe("green");
        expect(stood.map(({ after }) => after)).toStrictEqual(ran.map(({ after }) => after));
        expect(stood.map(effectsOfTurn)).toStrictEqual(ran.map(effectsOfTurn));
        for (const { command } of [...ran, ...stood]) {
          expect(StreamCommandSchema.parse(command)).toEqual(command);
        }
      }),
    );
  });

  it("stands on nothing but a place of the web", () => {
    const report = { type: "ReportTrunk", commit: commitNumber(1), reading: FIRST_READING };
    const canStandOn = (address: string) => [
      StreamCommandSchema.safeParse({ ...report, outcome: { kind: "passed", standsOn: { address } } })
        .success,
      StreamEventSchema.safeParse({ type: "TrunkPassed", standsOn: { address } }).success,
    ];
    expect(canStandOn("https://forge.test/shop/runs/41")).toEqual([true, true]);
    expect(canStandOn("javascript:alert(1)")).toEqual([false, false]);
  });

  it("is never red or green when a question about it failed, and red only after as many refusals as it is read", async () => {
    await fc.assert(
      fc.property(commitId, fc.array(outcome, { minLength: 1, maxLength: 5 }), (commit, said) => {
        const turns = tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), said);
        const counted = eventsOf(turns);
        const verdict = verdictOf(turns.at(-1)?.after ?? mergedBeforeTrunkWasRead(commit));
        if (counted.includes("TrunkUnread")) expect(verdict).toBe("unread");
        if (verdict === "unread") expect(counted.at(-1)).toBe("TrunkUnread");
        if (verdict === "red") {
          expect(counted).toEqual([...Array(TRUNK_READINGS - 1).fill("TrunkAskedAgain"), "TrunkFailed"]);
        }
      }),
    );
  });

  it("takes no report of a reading that it does not wait on, nor of another commit", async () => {
    await fc.assert(
      fc.property(
        commitId,
        fc.array(refusal, { maxLength: 1 }),
        reading,
        outcome,
        (commit, before, answered, said) => {
          const state =
            tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), before).at(-1)?.after ??
            mergedBeforeTrunkWasRead(commit);
          if (state.status !== "merged" || state.trunk.kind !== "asked")
            throw new Error("The trunk was read.");
          const late =
            answered === state.trunk.reading ? undefined : reportTrunkOutcome(state, said, answered);
          if (late) expect(decide(state, late, TEST_POLICY)).toEqual({ ok: true, value: [] });
          const elsewhere = { ...reportTrunkOutcome(state, said), commit: commitNumber(answered + 1_000) };
          expect(decide(state, elsewhere, TEST_POLICY)).toEqual({ ok: true, value: [] });
        },
      ),
    );
  });

  it("adds nothing once it is read, and still takes the report, so that repeating it is harmless", async () => {
    await fc.assert(
      fc.property(
        commitId,
        fc.array(outcome, { minLength: 1, maxLength: 3 }),
        reading,
        outcome,
        (commit, said, answered, again) => {
          const turns = tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), [...said, { kind: "passed" }]);
          const state = turns.at(-1)?.after ?? mergedBeforeTrunkWasRead(commit);
          expect(verdictOf(state)).toBeDefined();
          expect(decide(state, reportTrunkOutcome(state, again, answered), TEST_POLICY)).toEqual({
            ok: true,
            value: [],
          });
        },
      ),
    );
  });

  it("is read at most as many times as a red trunk needs, counted from one in whole numbers", () => {
    const commit = commitNumber(1);
    const told = (reading: number) => ({ type: "ReportTrunk", commit, reading, outcome: { kind: "passed" } });
    const asked = (reading: number) => ({ kind: "ReadTrunk", commit, reading });
    for (const number of [FIRST_READING, TRUNK_READINGS]) {
      expect(StreamCommandSchema.safeParse(told(number)).success).toBe(true);
      expect(EffectSchema.safeParse(asked(number)).success).toBe(true);
    }
    for (const number of [FIRST_READING - 1, FIRST_READING + 0.5, TRUNK_READINGS + 1]) {
      expect(StreamCommandSchema.safeParse(told(number)).success).toBe(false);
      expect(EffectSchema.safeParse(asked(number)).success).toBe(false);
    }
  });

  it("is a log that makes no sense when it is read again after it was read, or read of a stream that is not merged", () => {
    const read =
      tellEachTrunkOutcome(mergedBeforeTrunkWasRead(), [{ kind: "passed" }]).at(-1)?.after ??
      mergedBeforeTrunkWasRead();
    const events = [
      { type: "TrunkAskedAgain", gate: "tests", detail: "1 failed" },
      { type: "TrunkPassed" },
      { type: "TrunkFailed", gate: "tests", detail: "1 failed" },
      { type: "TrunkUnread", why: "nothing judged it" },
    ] as const;
    for (const event of events) {
      expect(evolve(read, event)).toEqual({ status: "inconsistent", event: event.type, previous: "merged" });
      expect(evolve(reviewing(), event)).toMatchObject({ status: "inconsistent", previous: "reviewing" });
    }
  });

  it("is unread when a question about it failed, at the first reading or after a refusal", async () => {
    await fc.assert(
      fc.property(commitId, fc.boolean(), refusal, unread, (commit, refusedFirst, first, failed) => {
        const turns = tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), [
          ...(refusedFirst ? [first] : []),
          failed,
        ]);
        const last = turns.at(-1);
        if (!last) throw new Error("The trunk was not read.");
        expect(last.events).toEqual([{ type: "TrunkUnread", why: failed.why }]);
        expect(verdictOf(last.after)).toBe("unread");
        expect(effectsAfter(last.before, last.events).effects).toEqual([]);
      }),
    );
  });

  it("writes in the log what it reads back as it was written, whatever the checks said", async () => {
    await fc.assert(
      fc.property(commitId, fc.array(outcome, { minLength: 1, maxLength: 3 }), (commit, said) => {
        for (const event of tellEachTrunkOutcome(mergedBeforeTrunkWasRead(commit), said).flatMap(
          (turn) => turn.events,
        )) {
          expect(StreamEventSchema.parse(event)).toEqual(event);
        }
      }),
    );
    const red = tellEachTrunkOutcome(mergedBeforeTrunkWasRead(), [REFUSED, REFUSED]).flatMap(
      (turn) => turn.events,
    );
    expect(red.map((event) => StreamEventSchema.parse(event))).toEqual([
      { type: "TrunkAskedAgain", gate: "tests", detail: "1 failed" },
      { type: "TrunkFailed", gate: "tests", detail: "1 failed" },
    ]);
  });

  it("asks for another reading only after a refusal that does not count yet", () => {
    const asked = mergedBeforeTrunkWasRead();
    const read = tellEachTrunkOutcome(asked, [{ kind: "passed" }]).at(-1)?.after ?? asked;
    const others = [
      { type: "TrunkPassed" },
      { type: "TrunkUnread", why: "nothing judged it" },
      { type: "TrunkFailed", gate: "tests", detail: "1 failed" },
      { type: "ChangeRecorded", record: { address: "https://forge.test/shop/pull/1", number: 1 } },
    ] as const;
    for (const event of others) expect(effectsOf(asked, event)).toEqual([]);
    const again = { type: "TrunkAskedAgain", gate: "tests", detail: "1 failed" } as const;
    expect(effectsOf(read, again)).toEqual([]);
    expect(effectsOf(reviewing(), again)).toEqual([]);
  });

  it("is not read of a stream that is not merged", async () => {
    const choices = fc.array(fc.nat(), { maxLength: 80 });
    await fc.assert(
      fc.property(plan, policy, choices, commitId, outcome, (steps, limits, picks, commit, said) => {
        for (const { before } of walk(steps, limits, picks, true)) {
          if (before.status === "merged") continue;
          const command = { type: "ReportTrunk", commit, reading: FIRST_READING, outcome: said } as const;
          expect(decide(before, command, limits)).toEqual({
            ok: false,
            refusal: { reason: "unexpected_command", status: before.status },
          });
        }
      }),
    );
  });
});
