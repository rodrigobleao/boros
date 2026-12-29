import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { MAX_WEB_ADDRESS_CHARS, type Place, PlaceSchema } from "../plan/place.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { place, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  changed,
  effectsOfTurn,
  ONE_STEP,
  passed,
  planned,
  ran,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, askOf, CHANGES, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const PULL = { address: "https://github.com/acme/shop/pull/7", number: 7 };
const ANOTHER = { address: "https://github.com/acme/shop/pull/9", number: 9 };
const ISSUE = { address: "https://github.com/acme/shop/issues/12", number: 12 };

const recordedAt = (record: Place): StreamCommand => ({ type: "RecordChange", record });

const [README] = CHANGES;

/** A stream of one step that the trunk is asked to take: text that nobody runs needs no review. */
function integrating(): StreamState {
  return told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran, passed, sealed, changed(README)).after;
}

/** An address of the web of exactly this many characters. */
function addressOf(chars: number): string {
  const start = "https://forge.test/";
  return `${start}${"a".repeat(chars - start.length)}`;
}

describe("a place outside boros where something of a stream is seen", () => {
  it("is an address of the web, as it was given, with the number it has there or with none", () => {
    expect(PlaceSchema.parse(PULL)).toStrictEqual(PULL);
    expect(PlaceSchema.parse({ address: "http://forge.test/shop/1" })).toStrictEqual({
      address: "http://forge.test/shop/1",
    });
  });

  it.each([
    ["an address that is fetched as a file", "ftp://forge.test/shop/1"],
    ["an address that runs a program", "javascript:alert(1)"],
    ["an address of the memory of a test", "memory://records/stream-1"],
    ["a path with no address", "/acme/shop/pull/7"],
    ["a name with nothing before it", "github.com/acme/shop/pull/7"],
    ["nothing", ""],
  ])("is refused with %s", (_what, address) => {
    expect(PlaceSchema.safeParse({ address }).success).toBe(false);
    expect(PlaceSchema.safeParse({ address, number: 7 }).success).toBe(false);
  });

  it("has an address no longer than the log keeps", () => {
    expect(MAX_WEB_ADDRESS_CHARS).toBe(2_000);
    const longest = addressOf(MAX_WEB_ADDRESS_CHARS);
    expect(PlaceSchema.parse({ address: longest })).toStrictEqual({ address: longest });
    expect(PlaceSchema.safeParse({ address: addressOf(MAX_WEB_ADDRESS_CHARS + 1) }).success).toBe(false);
  });

  it("has a number that counts from one, when it has one", () => {
    const numbered = (number: unknown) => PlaceSchema.safeParse({ address: PULL.address, number }).success;
    expect(numbered(1)).toBe(true);
    expect(numbered(0)).toBe(false);
    expect(numbered(1.5)).toBe(false);
    expect(numbered("7")).toBe(false);
    expect(PlaceSchema.safeParse({ number: 7 }).success).toBe(false);
  });
});

describe("a request that was asked in a place outside boros", () => {
  it("opens a stream whose first event says where, as it was said", () => {
    const asked = { type: "OpenStream", intent: "Sell books.", askedIn: ISSUE } as const;
    const turn = apply(ABSENT, asked, TEST_POLICY);
    expect(turn.events).toStrictEqual([{ type: "StreamOpened", intent: "Sell books.", askedIn: ISSUE }]);
    expect(StreamEventSchema.parse(turn.events[0])).toStrictEqual(turn.events[0]);
    expect(StreamCommandSchema.parse(asked)).toStrictEqual(asked);
  });

  it("is the only one that says so: a request that names no place opens a stream that names none", () => {
    const unnamed = { type: "OpenStream", intent: "Sell books.", askedIn: undefined } as const;
    expect(apply(ABSENT, unnamed, TEST_POLICY).events).toStrictEqual([
      { type: "StreamOpened", intent: "Sell books." },
    ]);
  });

  it("names a place of the web, in the command and in the event, or is refused", () => {
    const nowhere = { address: "memory://issues/12" };
    const asked = { type: "OpenStream", intent: "Sell books.", askedIn: nowhere };
    expect(StreamCommandSchema.safeParse(asked).success).toBe(false);
    expect(StreamEventSchema.safeParse({ ...asked, type: "StreamOpened" }).success).toBe(false);
  });
});

describe("where the record of the change of a stream is seen", () => {
  it("is taken while the trunk is asked to take the stream, and is all that changes: nothing new is asked", () => {
    const before = integrating();
    const turn = apply(before, recordedAt(PULL), TEST_POLICY);

    expect(turn.events).toStrictEqual([{ type: "ChangeRecorded", record: PULL }]);
    expect(StreamEventSchema.parse(turn.events[0])).toStrictEqual(turn.events[0]);
    expect(StreamCommandSchema.parse(recordedAt(PULL))).toStrictEqual(recordedAt(PULL));
    expect(turn.after).toStrictEqual({ ...before, record: PULL });
    expect(effectsOfTurn(turn)).toEqual([]);
  });

  it("is recorded once for an address: told again, as after a crash, it is taken and adds nothing", () => {
    const once = apply(integrating(), recordedAt(PULL), TEST_POLICY).after;

    expect(decide(once, recordedAt(PULL), TEST_POLICY)).toStrictEqual({ ok: true, value: [] });
    expect(decide(once, recordedAt({ address: PULL.address }), TEST_POLICY)).toStrictEqual({
      ok: true,
      value: [],
    });
  });

  it("is recorded again when the record is somewhere else, and the stream keeps the last place", () => {
    const once = apply(integrating(), recordedAt(PULL), TEST_POLICY).after;
    const moved = apply(once, recordedAt(ANOTHER), TEST_POLICY);

    expect(moved.events).toStrictEqual([{ type: "ChangeRecorded", record: ANOTHER }]);
    expect(moved.after).toStrictEqual({ ...once, record: ANOTHER });
  });

  it("is a place of the web, in the command and in the event, or is refused", () => {
    const nowhere = { address: "memory://records/stream-1" };
    expect(StreamCommandSchema.safeParse(recordedAt(nowhere)).success).toBe(false);
    expect(StreamEventSchema.safeParse({ type: "ChangeRecorded", record: nowhere }).success).toBe(false);
    expect(StreamCommandSchema.safeParse({ type: "RecordChange" }).success).toBe(false);
    expect(StreamEventSchema.safeParse({ type: "ChangeRecorded" }).success).toBe(false);
  });

  it("stays with the stream that reaches the trunk", () => {
    const recorded = apply(integrating(), recordedAt(PULL), TEST_POLICY).after;
    if (recorded.status !== "integrating") throw new Error("The trunk was not asked.");
    const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: recorded.head } };

    expect(told(TEST_POLICY, recorded, merged).after).toStrictEqual({
      status: "merged",
      commit: recorded.head,
      trunk: { kind: "asked", reading: 1 },
      record: PULL,
    });
  });

  it("stays with a stream that is parked, beside where it stopped and not in it, and with the one taken up again", () => {
    const recorded = apply(integrating(), recordedAt(PULL), TEST_POLICY).after;
    const failed = { type: "ReportEffectFailure", ask: 0, why: "The remote is away." };
    const parked = told(TEST_POLICY, recorded, failed).after;

    expect(parked).toStrictEqual({
      status: "parked",
      reason: "effect_failed",
      detail: "The remote is away.",
      at: integrating(),
      record: PULL,
    });
    const again = told(TEST_POLICY, parked, { type: "ResumeStream" }).after;
    expect(again).toStrictEqual({ ...integrating(), ask: askOf(recorded) + 1, record: PULL });
  });

  it("cannot follow, in a log, a stream that the trunk is not asked to take", () => {
    const event = { type: "ChangeRecorded", record: PULL } as const;
    expect(evolve(ABSENT, event)).toStrictEqual({
      status: "inconsistent",
      event: "ChangeRecorded",
      previous: "absent",
    });
    expect(evolve(planned(), event)).toStrictEqual({
      status: "inconsistent",
      event: "ChangeRecorded",
      previous: "ready",
    });
  });
});

/** The same commands without the ones that say where the record is, told to a stream of its own. */
function withoutRecords(turns: readonly Turn[]): StreamState[] {
  let state: StreamState = ABSENT;
  return turns.map(({ command, policy: decidedUnder }) => {
    if (command.type !== "RecordChange") state = apply(state, command, decidedUnder).after;
    return state;
  });
}

describe("where the record of a change is seen, whatever the stream is doing", () => {
  it("is taken exactly while the trunk is asked to take the stream, and refused as out of place otherwise", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, place, (steps, limits, picks, record) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          const decision = decide(after, recordedAt(record), limits);
          if (after.status === "integrating") {
            const known = after.record?.address === record.address;
            expect(decision).toStrictEqual({
              ok: true,
              value: known ? [] : [{ type: "ChangeRecorded", record }],
            });
          } else {
            expect(decision).toStrictEqual({
              ok: false,
              refusal: { reason: "unexpected_command", status: after.status },
            });
          }
        }
      }),
    );
  });

  it("is told twice and recorded once, and the stream that was told is as it was but for the place", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, place, (steps, limits, picks, record) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          if (after.status !== "integrating") continue;
          const first = apply(after, recordedAt(record), limits);
          const second = apply(first.after, recordedAt(record), limits);
          expect([...first.events, ...second.events].length).toBeLessThanOrEqual(1);
          expect(second.after).toStrictEqual({ ...after, record });
          expect(effectsOfTurn(first)).toEqual([]);
        }
      }),
    );
  });

  it("changes nothing else of the life of a stream: without it, the same commands lead to the same stream", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walk(steps, limits, picks, true);
        const plain = withoutRecords(turns);
        turns.forEach(({ after }, index) => {
          const { record: _, ...doing } = after;
          expect(doing).toStrictEqual(plain[index]);
        });
      }),
    );
  });

  it("is kept by the stream from then on: its state names the last place that its log names, and none before", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let last: Place | undefined;
        for (const { events, after } of walk(steps, limits, picks, true)) {
          for (const event of events) if (event.type === "ChangeRecorded") last = event.record;
          expect("record" in after).toBe(last !== undefined);
          expect(after.record).toStrictEqual(last);
        }
      }),
    );
  });

  it("is said by walks, so that the properties of a stream are tried with it", async () => {
    const walks = await fc.sample(fc.tuple(plan, policy, choices), { numRuns: 300, seed: 7 });
    const said = walks.flatMap(([steps, limits, picks]) =>
      walk(steps, limits, picks, true).flatMap((turn) => turn.events.map((event) => event.type)),
    );
    expect(said).toContain("ChangeRecorded");
    expect(said).toContain("StreamMerged");
  });
});
