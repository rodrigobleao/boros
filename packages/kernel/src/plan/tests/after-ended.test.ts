import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { evolve } from "../../evolve/evolve.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import {
  type EndingShortOfTrunk,
  EndingShortOfTrunkSchema,
  StreamCommandSchema,
} from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { ABSENT, isParkedAsAfterEnded, stoppedFor } from "../../state/state.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { leaveOutUrgency } from "../../testing/asked-by-nothing.ts";
import { parkedFor } from "../../testing/named-streams.ts";
import { cancelled, effectsOfTurn, planned, resume } from "../../testing/telling.ts";
import { leaveOutTrunkCompared } from "../../testing/trunk-comparisons.ts";
import { apply, walk } from "../../testing/walk.ts";
import { type ParkReason, ParkReasonSchema } from "../plan.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const cameAfter = StreamIdSchema.parse("orders-page");
const stillParked = StreamIdSchema.parse("orders-model");
const root = StreamIdSchema.parse("orders-table");
const REFUSED_WHILE_PARKED = {
  ok: false,
  refusal: { reason: "unexpected_command", status: "parked" },
} as const;
const OTHER_PARK_REASONS = ParkReasonSchema.options.filter((reason) => reason !== "after_ended");
const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
const WAITING = [queued, planned()];

const WORDS: Record<EndingShortOfTrunk, string> = {
  parked: "The stream orders-page, which this one was to come after, is parked.",
  cancelled: "The stream orders-page, which this one was to come after, was cancelled.",
  above_tier:
    "The stream orders-page, which this one was to come after, ended above the tier that its request lets into the trunk.",
  unreadable: "The stream orders-page, which this one was to come after, has a log that cannot be read.",
};

const PARKED_BEHIND_ROOT: Record<EndingShortOfTrunk, string> = {
  parked:
    "The stream orders-page, which this one was to come after, is parked. The first of its chain, the stream orders-table, is parked.",
  cancelled:
    "The stream orders-page, which this one was to come after, is parked. The first of its chain, the stream orders-table, was cancelled.",
  above_tier:
    "The stream orders-page, which this one was to come after, is parked. The first of its chain, the stream orders-table, ended above the tier that its request lets into the trunk.",
  unreadable:
    "The stream orders-page, which this one was to come after, is parked. The first of its chain, the stream orders-table, has a log that cannot be read.",
};

const INCONSISTENT_AFTER_PARK = { status: "inconsistent", event: "StreamParked", previous: "parked" };

const parkEventFor = (reason: ParkReason) =>
  ({ type: "StreamParked", reason, detail: "as the log says" }) as const;

const ENDINGS = WAITING.flatMap((state) =>
  EndingShortOfTrunkSchema.options.map((how) => ({ status: state.status, how, state })),
);

describe("a stream that waits for its start, when one it was to come after will not enter the trunk", () => {
  it("is tried both before it has a plan and after", () => {
    expect(WAITING.map(({ status }) => status)).toEqual(["queued", "ready"]);
  });

  it.each(ENDINGS)("is parked while $status when the other ended as $how, and names it", ({ state, how }) => {
    const { events, after } = apply(state, { type: "AfterEnded", cameAfter, how }, TEST_POLICY);
    const detail = WORDS[how];
    expect(events).toStrictEqual([{ type: "StreamParked", reason: "after_ended", detail, cameAfter }]);
    expect(after).toStrictEqual({ status: "parked", reason: "after_ended", detail, at: state });
  });

  it.each(ENDINGS)("waits as it did while $status once its owner takes it up again", ({ state, how }) => {
    const parked = apply(state, { type: "AfterEnded", cameAfter, how }, TEST_POLICY).after;
    expect(apply(parked, resume, TEST_POLICY).after).toStrictEqual(state);
  });
});

describe("a stream that waits for its start, when the one it was to come after is parked behind another", () => {
  it.each(ENDINGS)(
    "is parked while $status and names both, and says that the first of the chain ended as $how",
    ({ state, how }) => {
      const ended = { type: "AfterEnded", cameAfter, how: "parked", chainRoot: { id: root, how } } as const;
      const { events, after } = apply(state, ended, TEST_POLICY);
      const detail = PARKED_BEHIND_ROOT[how];
      expect(events).toStrictEqual([
        { type: "StreamParked", reason: "after_ended", detail, cameAfter, chainRoot: root },
      ]);
      expect(after).toStrictEqual({ status: "parked", reason: "after_ended", detail, at: state });
      expect(apply(after, resume, TEST_POLICY).after).toStrictEqual(state);
    },
  );

  it.each(ENDINGS)(
    "is parked while $status in the words of one that names no chain when the next, $how, is the first of it",
    ({ state, how }) => {
      const ended = { type: "AfterEnded", cameAfter, how, chainRoot: { id: cameAfter, how } } as const;
      expect(apply(state, ended, TEST_POLICY).events).toStrictEqual([
        { type: "StreamParked", reason: "after_ended", detail: WORDS[how], cameAfter },
      ]);
    },
  );

  it("names another first of the chain when it is told of one while it is parked, with no second end", () => {
    const behind = (id: typeof root) =>
      ({ type: "AfterEnded", cameAfter, how: "parked", chainRoot: { id, how: "parked" } }) as const;
    const first = apply(planned(), behind(stillParked), TEST_POLICY);
    expect(first.events).toMatchObject([{ cameAfter, chainRoot: stillParked }]);

    const second = apply(first.after, behind(root), TEST_POLICY);

    const detail = PARKED_BEHIND_ROOT.parked;
    expect(second.events).toStrictEqual([
      { type: "StreamParked", reason: "after_ended", detail, cameAfter, chainRoot: root },
    ]);
    expect(second.after).toStrictEqual({ ...first.after, detail });
    expect(effectsOfTurn(second)).toEqual([]);
  });
});

describe("a stream parked for the end of one it was to come after, when it is told of the end of another", () => {
  it.each(ENDINGS)(
    "is parked for that one, $how, where it stopped while $status, and no second end is announced",
    ({ state, how }) => {
      const first = apply(state, { type: "AfterEnded", cameAfter, how: "parked" }, TEST_POLICY);
      expect(effectsOfTurn(first)).toEqual([{ kind: "Announce", ending: "parked" }]);

      const second = apply(first.after, { type: "AfterEnded", cameAfter: stillParked, how }, TEST_POLICY);

      const detail = WORDS[how].replace("orders-page", "orders-model");
      expect(second.events).toStrictEqual([
        { type: "StreamParked", reason: "after_ended", detail, cameAfter: stillParked },
      ]);
      expect(second.after).toStrictEqual({ status: "parked", reason: "after_ended", detail, at: state });
      expect(effectsOfTurn(second)).toEqual([]);
      expect(apply(second.after, resume, TEST_POLICY).after).toStrictEqual(state);
    },
  );

  it.each(OTHER_PARK_REASONS)(
    "is refused when it is parked for %s, and so is a log that says it",
    (reason) => {
      const parked = parkedFor(reason);
      const ended = { type: "AfterEnded", cameAfter, how: "parked" } as const;
      expect(decide(parked, ended, TEST_POLICY)).toEqual(REFUSED_WHILE_PARKED);
      expect(evolve(parked, parkEventFor("after_ended"))).toEqual(INCONSISTENT_AFTER_PARK);
    },
  );

  it("is refused once its owner cancelled it on top of that park", () => {
    const first = apply(planned(), { type: "AfterEnded", cameAfter, how: "parked" }, TEST_POLICY).after;
    const given = cancelled(TEST_POLICY, first);
    expect(given).toMatchObject({ reason: "cancelled", cancelledFrom: "after_ended" });
    const second = { type: "AfterEnded", cameAfter: stillParked, how: "parked" } as const;
    expect(decide(given, second, TEST_POLICY)).toEqual(REFUSED_WHILE_PARKED);
  });

  it("is read from a log as inconsistent when it is parked again for neither that nor a cancel", () => {
    const reasons = OTHER_PARK_REASONS.filter((reason) => reason !== "cancelled");
    expect(reasons).toHaveLength(ParkReasonSchema.options.length - 2);
    for (const reason of reasons) {
      const read = evolve(parkedFor("after_ended"), parkEventFor(reason));
      expect(read, reason).toEqual(INCONSISTENT_AFTER_PARK);
    }
  });

  it("goes on from exactly where it would have after the first park, whatever happened before", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after: once } of walk(steps, limits, picks, true)) {
          if (!isParkedAsAfterEnded(once)) continue;
          const told = { type: "AfterEnded", cameAfter: stillParked, how: "cancelled" } as const;
          const twice = apply(once, told, limits).after;
          const direct = apply(once, resume, limits);
          const afterSecond = apply(twice, resume, limits);
          expect(afterSecond.events).toEqual(direct.events);
          if (direct.events.length > 0) expect(afterSecond.after).toStrictEqual(direct.after);
          const detail = "The stream orders-model, which this one was to come after, was cancelled.";
          expect(twice).toStrictEqual({ ...once, detail });
        }
      }),
    );
  });
});

describe("the end of a stream that another was to come after, whatever that other is doing", () => {
  it("parks it exactly when it waits for its start or is parked for such an end already, with one event, and is refused at any other moment", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, after } of walk(steps, limits, picks, true)) {
          for (const state of [before, after]) {
            const decision = decide(state, { type: "AfterEnded", cameAfter, how: "parked" }, limits);
            const waits =
              state.status === "queued" ||
              state.status === "ready" ||
              (state.status === "parked" && state.reason === "after_ended");
            const parked = { type: "StreamParked", reason: "after_ended", detail: WORDS.parked, cameAfter };
            expect(decision).toEqual(
              waits
                ? { ok: true, value: [parked] }
                : { ok: false, refusal: { reason: "unexpected_command", status: state.status } },
            );
          }
        }
      }),
    );
  });

  it("is the only thing that makes a park name another stream", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { command, events } of walk(steps, limits, picks, true)) {
          for (const event of events) {
            if (event.type !== "StreamParked") continue;
            const isOfTheOther = command.type === "AfterEnded";
            expect(event.reason === "after_ended").toBe(isOfTheOther);
            expect("cameAfter" in event).toBe(isOfTheOther);
            expect("chainRoot" in event).toBe(isOfTheOther && command.chainRoot !== undefined);
          }
        }
      }),
    );
  });

  it("changes nothing of where the stream goes on from when it is taken up again", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, command, events, after } of walk(steps, limits, picks, true)) {
          if (command.type !== "ResumeStream" || events.length === 0) continue;
          if (before.status !== "parked" || stoppedFor(before) !== "after_ended") continue;
          expect({ ...leaveOutTrunkCompared(leaveOutUrgency(after)), record: undefined }).toEqual({
            ...before.at,
            record: undefined,
            partOfBoros: undefined,
            wasRequestCalledInvalid: false,
          });
        }
      }),
    );
  });
});

describe("what is written of a stream that another was to come after", () => {
  const parked = { type: "StreamParked", reason: "after_ended", detail: "It is parked." };
  const ended = { type: "AfterEnded", cameAfter: "orders-page", how: "parked" };

  it("is the name of a stream, which a park written before says nothing of", () => {
    expect(StreamEventSchema.parse(parked)).toStrictEqual(parked);
    expect(StreamEventSchema.parse({ ...parked, cameAfter })).toStrictEqual({ ...parked, cameAfter });
    expect(StreamEventSchema.safeParse({ ...parked, cameAfter: "orders page" }).success).toBe(false);
  });

  it("is also the name of the first of its chain, which a park written before says nothing of", () => {
    const behind = { ...parked, cameAfter, chainRoot: root };
    expect(StreamEventSchema.parse(behind)).toStrictEqual(behind);
    expect(StreamEventSchema.safeParse({ ...behind, chainRoot: "orders table" }).success).toBe(false);
  });

  it("is told with the first of its chain by its name and how it ended, and not by one of the two alone", () => {
    const behind = { ...ended, chainRoot: { id: root, how: "cancelled" } };
    expect(StreamCommandSchema.parse(behind)).toStrictEqual(behind);
    for (const wrong of [
      { id: root },
      { how: "cancelled" },
      { id: root, how: "merged" },
      { id: "", how: "parked" },
    ]) {
      expect(StreamCommandSchema.safeParse({ ...ended, chainRoot: wrong }).success).toBe(false);
    }
  });

  it("is told with the name and one of the four ways to end short of the trunk", () => {
    expect(EndingShortOfTrunkSchema.options).toEqual(["parked", "cancelled", "above_tier", "unreadable"]);
    expect(StreamCommandSchema.parse(ended)).toStrictEqual(ended);
    for (const wrong of [
      { how: "merged" },
      { how: undefined },
      { cameAfter: "" },
      { cameAfter: undefined },
    ]) {
      expect(StreamCommandSchema.safeParse({ ...ended, ...wrong }).success).toBe(false);
    }
  });
});
