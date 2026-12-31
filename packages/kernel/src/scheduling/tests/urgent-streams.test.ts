import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NamesOfPartsSchema } from "../../plan/part.ts";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import type { StreamState } from "../../state/state.ts";
import { MERGED, parkedFor, QUEUED, READY, UNREADABLE } from "../../testing/named-streams.ts";
import type { StreamInReach } from "../reach-of-names.ts";
import { findUrgentStreams } from "../urgent-streams.ts";

type StreamAsked = StreamInReach & { readonly id: StreamId };

const idsNamed = (...names: string[]): StreamId[] => names.map((name) => StreamIdSchema.parse(name));

const asked = (id: string, comesAfter: string[] = [], state: StreamState = READY): StreamAsked => ({
  id: StreamIdSchema.parse(id),
  state,
  comesAfter: idsNamed(...comesAfter),
});
const urgent = (stream: StreamAsked): StreamAsked => ({
  ...stream,
  state: { ...stream.state, urgent: true },
});
const dividedInto = (...parts: string[]): StreamState => ({
  status: "divided",
  parts: NamesOfPartsSchema.parse(parts),
});

const findIn = (...streams: StreamAsked[]) =>
  findUrgentStreams(new Map(streams.map((stream) => [stream.id, stream])));
const urgentIn = (...streams: StreamAsked[]) => [...findIn(...streams).reached].toSorted();

describe("the streams that are urgent now", () => {
  it("are the ones of which it was said, and what each waits for, however far back", () => {
    const chain = [asked("one"), asked("two", ["one"], QUEUED), asked("beside")];
    expect(urgentIn(...chain, asked("three", ["two"]), asked("four", ["three"]))).toEqual([]);
    expect(urgentIn(...chain, urgent(asked("three", ["two"])), asked("four", ["three"]))).toEqual([
      "one",
      "three",
      "two",
    ]);
  });

  it("are all the parts in place of a stream that was divided, and what its first part waits for", () => {
    const parts = [asked("shop-1", ["groundwork"]), asked("shop-2", ["shop-1"])];
    const streams = [asked("groundwork"), ...parts, asked("beside")];
    const shop = asked("shop", ["not-read"], dividedInto("shop-1", "shop-2"));
    expect(urgentIn(...streams, urgent(shop))).toEqual(["groundwork", "shop", "shop-1", "shop-2"]);
    expect(urgentIn(...streams, shop, urgent(asked("after-shop", ["shop"])))).toEqual([
      "after-shop",
      "groundwork",
      "shop",
      "shop-1",
      "shop-2",
    ]);
  });

  it.each([
    { state: "parked", waiting: parkedFor("planning_failed") },
    { state: "parked for what it came after", waiting: parkedFor("after_ended") },
    { state: "cancelled", waiting: parkedFor("cancelled") },
    { state: "not readable", waiting: UNREADABLE },
  ])("are not what an urgent stream comes after while that one is $state", ({ waiting }) => {
    expect(urgentIn(asked("one"), urgent(asked("two", ["one"], waiting)))).toEqual(["two"]);
  });

  it("are none that is in the trunk, whether it was said of it or something waits for it", () => {
    const streams = [asked("one", [], MERGED), asked("open"), urgent(asked("two", ["one", "open"]))];
    expect(urgentIn(...streams)).toEqual(["open", "two"]);
    expect(urgentIn(urgent(asked("one", ["open"], MERGED)), asked("open"))).toEqual([]);
  });

  it("are found once each stream that they lead to was read, and those are said", () => {
    const found = findIn(urgent(asked("three", ["two", "other"])), asked("other", ["two"]));
    expect(found.notRead).toEqual(["two"]);
    expect(findIn(asked("three", ["two"])).notRead).toEqual([]);
  });

  it("are, with the word said of any streams, those with a way to them from one of these alone", async () => {
    const drawn = fc.array(
      fc.record({
        state: fc.constantFrom(QUEUED, READY, READY, parkedFor("cancelled"), MERGED),
        earlier: fc.array(fc.nat({ max: 7 }), { maxLength: 2 }),
        isSaid: fc.boolean(),
      }),
      { minLength: 1, maxLength: 8 },
    );
    const seen = { followed: 0, stoppedAtParked: 0 };
    await fc.assert(
      fc.property(drawn, (requests) => {
        const streams = requests.map(({ state, earlier, isSaid }, index) => {
          const comesAfter = earlier.filter((other) => other < index).map((other) => `s${other}`);
          const stream = asked(`s${index}`, comesAfter, state);
          return { ...(isSaid ? urgent(stream) : stream), isSaid };
        });
        const found = findIn(...streams).reached;
        for (const { id, state, isSaid } of streams) {
          const waiters = streams.filter(({ comesAfter }) => comesAfter.includes(id));
          const waitsUrgently = waiters.some(
            (waiter) => found.has(waiter.id) && waiter.state.status !== "parked",
          );
          expect(found.has(id)).toBe(state.status !== "merged" && (isSaid || waitsUrgently));
          if (found.has(id) && !isSaid) seen.followed += 1;
          if (!found.has(id) && waiters.some((waiter) => found.has(waiter.id))) seen.stoppedAtParked += 1;
        }
      }),
    );
    expect(seen.followed).toBeGreaterThan(0);
    expect(seen.stoppedAtParked).toBeGreaterThan(0);
  });
});
