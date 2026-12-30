import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NamesOfPartsSchema } from "../../plan/part.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { ABSENT, type StreamState } from "../../state/state.ts";
import { policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  MERGED as merged,
  namedStreams,
  parkedFor,
  QUEUED,
  READY,
  streamsOfWhichSomeNameMergedOnes,
  streamsOfWhichSomeNameOthers,
  UNREADABLE,
} from "../../testing/named-streams.ts";
import { cancel, cancelled, start, told } from "../../testing/telling.ts";
import { instantAt } from "../../testing/walk.ts";
import { findLastPartOfDivided, type NamedStream, waitOf } from "../after.ts";
import { type StreamSnapshot, selectStartable } from "../schedule.ts";

const now = fc.nat({ max: 40 }).map(instantAt);

const named = (id: string, state: StreamState, willBeTakenUpAgain = false): NamedStream => ({
  id: StreamIdSchema.parse(id),
  state,
  willBeTakenUpAgain,
});

const running = told(TEST_POLICY, READY, start).after;
const stopping = told(TEST_POLICY, running, cancel).after;
const aboveTier = parkedFor("needs_authorization");

const DIVIDED: StreamState = {
  status: "divided",
  parts: NamesOfPartsSchema.parse(["on-its-way-1", "on-its-way-2"]),
};

const isMerged = ({ state }: NamedStream) => state.status === "merged";

const isOnItsWay = ({ state, willBeTakenUpAgain }: NamedStream) =>
  state.status === "parked"
    ? willBeTakenUpAgain
    : !["merged", "inconsistent", "absent"].includes(state.status);

const endedElsewhere = (all: readonly NamedStream[]) =>
  all.filter((each) => !isMerged(each) && !isOnItsWay(each));

const isKeptWaiting = ({ after }: StreamSnapshot) => after !== undefined && !after.every(isMerged);

describe("what a stream that comes after others waits for", () => {
  it("is nothing when it names none, or when every one it names is merged", () => {
    expect(merged.status).toBe("merged");
    expect(waitOf([])).toStrictEqual({ kind: "free" });
    expect(waitOf([named("first", merged), named("second", merged)])).toStrictEqual({ kind: "free" });
  });

  it.each([
    { what: "waits for its planning", state: QUEUED, status: "queued" },
    { what: "waits for its next step", state: READY, status: "ready" },
    { what: "is at work", state: running, status: "running" },
    { what: "was told to stop and still answers", state: stopping, status: "stopping" },
    { what: "was divided, and whose parts have the work ahead", state: DIVIDED, status: "divided" },
  ])("is the one that $what, and not the one that is merged", ({ state, status }) => {
    expect(state.status).toBe(status);
    expect(waitOf([named("in-trunk", merged), named("on-its-way", state)])).toStrictEqual({
      kind: "waits",
      names: ["on-its-way"],
    });
  });

  it("is a parked one for as long as boros will take it up again by itself", () => {
    const parked = parkedFor("effect_failed");
    expect(waitOf([named("other", parked, true)])).toStrictEqual({ kind: "waits", names: ["other"] });
    expect(waitOf([named("other", parked, false)])).toStrictEqual({
      kind: "ended",
      cameAfter: "other",
      how: "parked",
    });
  });

  it.each([
    { what: "was cancelled", state: cancelled(TEST_POLICY, running), how: "cancelled" },
    { what: "stopped above its tier", state: aboveTier, how: "above_tier" },
    {
      what: "stopped above its tier and was then cancelled",
      state: cancelled(TEST_POLICY, aboveTier),
      how: "cancelled",
    },
    { what: "has no attempt left", state: parkedFor("attempts_exhausted"), how: "parked" },
    { what: "came after one that ended", state: parkedFor("after_ended"), how: "parked" },
    { what: "has a log that cannot be read", state: UNREADABLE, how: "unreadable" },
    { what: "has no event in its log", state: ABSENT, how: "unreadable" },
  ])("is over once one of them $what, and says so", ({ state, how }) => {
    expect(waitOf([named("on-its-way", READY), named("other", state)])).toStrictEqual({
      kind: "ended",
      cameAfter: "other",
      how,
    });
  });

  it("is over for one whose log cannot be read, also when what was read of it says that it is taken up again", () => {
    const unreadable: NamedStream = { ...named("other", UNREADABLE), willBeTakenUpAgain: true };
    expect(waitOf([unreadable])).toStrictEqual({ kind: "ended", cameAfter: "other", how: "unreadable" });
  });

  it("names the first that ended when several did", () => {
    const both = [named("first", aboveTier), named("second", UNREADABLE)];
    expect(waitOf(both)).toStrictEqual({ kind: "ended", cameAfter: "first", how: "above_tier" });
  });

  it("has ended when any named stream has ended elsewhere, and names one that did", async () => {
    await fc.assert(
      fc.property(namedStreams, (all) => {
        const ended = endedElsewhere(all).map(({ id }) => id);
        const wait = waitOf(all);
        expect(wait.kind === "ended").toBe(ended.length > 0);
        if (wait.kind === "ended") expect(ended).toContain(wait.cameAfter);
      }),
    );
  });

  it("names every stream not yet merged while none has ended elsewhere", async () => {
    await fc.assert(
      fc.property(namedStreams, (all) => {
        fc.pre(endedElsewhere(all).length === 0);
        const names = all.filter((each) => !isMerged(each)).map(({ id }) => id);
        expect(waitOf(all)).toStrictEqual(names.length === 0 ? { kind: "free" } : { kind: "waits", names });
      }),
    );
  });
});

describe("the stream that stands for one that was divided", () => {
  it("is its last part, however many parts it has", () => {
    expect(findLastPartOfDivided(DIVIDED)).toBe("on-its-way-2");
    const parts = NamesOfPartsSchema.parse(["shop-1", "shop-2", "shop-3"]);
    expect(findLastPartOfDivided({ status: "divided", parts })).toBe("shop-3");
  });

  it.each([ABSENT, QUEUED, READY, running, stopping, merged, aboveTier, UNREADABLE])(
    "is none for a stream that is not divided: $status",
    (state) => {
      expect(findLastPartOfDivided(state)).toBeUndefined();
    },
  );
});

describe("the scheduler, when streams come after others", () => {
  it("never chooses a stream that names another to start before the other is merged", async () => {
    await fc.assert(
      fc.property(streamsOfWhichSomeNameOthers, policy, now, (snapshots, limits, instant) => {
        const started = selectStartable(snapshots, limits, instant);
        const waiting = snapshots.filter(isKeptWaiting).map(({ id }) => id);
        expect(started.filter((id) => waiting.includes(id))).toEqual([]);
      }),
    );
  });

  it("never lets a waiting stream keep a later stream that may start from starting", async () => {
    await fc.assert(
      fc.property(streamsOfWhichSomeNameOthers, policy, now, (snapshots, limits, instant) => {
        const withoutTheWaiting = snapshots.filter((stream) => !isKeptWaiting(stream));
        expect(selectStartable(snapshots, limits, instant)).toEqual(
          selectStartable(withoutTheWaiting, limits, instant),
        );
      }),
    );
  });

  it("schedules a stream whose named streams are all merged as one that names none", async () => {
    await fc.assert(
      fc.property(streamsOfWhichSomeNameMergedOnes, policy, now, (snapshots, limits, instant) => {
        const namingNone = snapshots.map(({ id, state }) => ({ id, state }));
        expect(selectStartable(snapshots, limits, instant)).toEqual(
          selectStartable(namingNone, limits, instant),
        );
      }),
    );
  });

  it("gives the one free place to the later stream while the older waits, and to the older once it may start", () => {
    const place = { ...TEST_POLICY, maxConcurrentStreams: 1 };
    const later = { id: StreamIdSchema.parse("later"), state: QUEUED };
    const older = (other: StreamState) => ({
      id: StreamIdSchema.parse("older"),
      state: QUEUED,
      after: [named("other", other)],
    });
    expect(selectStartable([older(running), later], place, instantAt(0))).toEqual(["later"]);
    expect(selectStartable([older(aboveTier), later], place, instantAt(0))).toEqual(["later"]);
    expect(selectStartable([older(merged), later], place, instantAt(0))).toEqual(["older"]);
  });
});
