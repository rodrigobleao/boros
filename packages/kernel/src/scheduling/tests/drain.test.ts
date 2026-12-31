import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NamesOfPartsSchema } from "../../plan/part.ts";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import type { StreamState } from "../../state/state.ts";
import { MERGED, parkedFor, QUEUED, READY } from "../../testing/named-streams.ts";
import { streamsHeldByDrains } from "../drain.ts";
import { followNamesAndParts, type StreamInReach } from "../reach-of-names.ts";

type StreamAsked = StreamInReach & { readonly id: StreamId; readonly hasStarted: boolean };

const idsNamed = (...names: string[]): StreamId[] => names.map((name) => StreamIdSchema.parse(name));

const asked = (id: string, comesAfter: string[] = [], state: StreamState = READY): StreamAsked => ({
  id: StreamIdSchema.parse(id),
  state,
  comesAfter: idsNamed(...comesAfter),
  hasStarted: false,
});

const divided = (id: string, parts: string[], comesAfter: string[] = []): StreamAsked =>
  asked(id, comesAfter, { status: "divided", parts: NamesOfPartsSchema.parse(parts) });

const readAll = (streams: readonly StreamAsked[]) => new Map(streams.map((stream) => [stream.id, stream]));

function heldUnder(streams: readonly StreamAsked[], ...drains: (readonly StreamId[])[]): StreamId[] {
  const reaches = drains.map((names) => followNamesAndParts(names, readAll(streams)).reached);
  return streamsHeldByDrains(streams, reaches);
}

const shopDividedInThree = [
  asked("groundwork"),
  divided("shop", ["shop-1", "shop-2", "shop-3"]),
  asked("shop-1", ["groundwork"]),
  asked("shop-2", ["shop-1"]),
  asked("shop-3", ["shop-2"]),
  asked("after-shop", ["shop"]),
];

const waitingState = fc.constantFrom(QUEUED, READY, parkedFor("after_ended"));

const streamsWithEdgesAndParts: fc.Arbitrary<StreamAsked[]> = fc
  .array(
    fc.record({
      state: waitingState,
      earlier: fc.array(fc.nat({ max: 7 }), { maxLength: 3 }),
      partsBesideFirst: fc.nat({ max: 2 }),
      hasStarted: fc.boolean(),
    }),
    { minLength: 1, maxLength: 8 },
  )
  .map((requests) =>
    requests.flatMap(({ state, earlier, partsBesideFirst, hasStarted }, index) => {
      const comesAfter = earlier.filter((other) => other < index).map((other) => `request-${other}`);
      const id = `request-${index}`;
      if (partsBesideFirst === 0)
        return [{ ...asked(id, hasStarted ? [] : comesAfter, hasStarted ? MERGED : state), hasStarted }];
      const parts = Array.from({ length: partsBesideFirst + 1 }, (_, part) => `${id}-${part + 1}`);
      return [
        divided(id, parts, comesAfter),
        ...parts.map((part, before) =>
          asked(part, before === 0 ? comesAfter : parts.slice(before - 1, before), state),
        ),
      ];
    }),
  );

const streamsAndNames = streamsWithEdgesAndParts.chain((streams) => {
  const names = fc.subarray(streams.map(({ id }) => id));
  return fc.record({ streams: fc.constant(streams), names, otherNames: names });
});

const whatItWaitsFor = ({ state, comesAfter }: StreamAsked): readonly StreamId[] =>
  state.status === "divided" ? state.parts : comesAfter;

describe("what a drain holds back", () => {
  it("is every stream that has not started when it names none, and nothing that has", () => {
    const streams = [asked("waits"), { ...asked("goes-on"), hasStarted: true }, asked("waits-too")];
    expect(heldUnder(streams, [])).toEqual(["waits", "waits-too"]);
  });

  it("is nothing with no drain", () => {
    expect(heldUnder([asked("waits"), { ...asked("goes-on"), hasStarted: true }])).toEqual([]);
  });

  it("is neither a named stream nor what it comes after, however far back, and is what comes after it", () => {
    const chain = [asked("one"), asked("two", ["one"]), asked("three", ["two"]), asked("four", ["three"])];
    expect(heldUnder([...chain, asked("beside")], idsNamed("three"))).toEqual(["four", "beside"]);
  });

  it.each([
    { named: "shop", held: ["after-shop"] },
    { named: "after-shop", held: [] },
    { named: "shop-2", held: ["shop", "shop-3", "after-shop"] },
    { named: "groundwork", held: ["shop", "shop-1", "shop-2", "shop-3", "after-shop"] },
  ])("takes a divided name for all its parts, and no later part with a named one: $named", (row) => {
    expect(heldUnder(shopDividedInThree, idsNamed(row.named))).toEqual(row.held);
  });

  it("is what either of two drains holds: a stream passes when each names it, or something after it", () => {
    const streams = [asked("one"), asked("two", ["one"]), asked("three", ["one"]), asked("four")];
    expect(heldUnder(streams, idsNamed("two", "four"), idsNamed("three"))).toEqual(["two", "three", "four"]);
    expect(heldUnder(streams, idsNamed("two"), idsNamed("two", "four"))).toEqual(["three", "four"]);
  });

  it("lets through only what is named or what something let through waits for, and all of that", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.property(streamsAndNames, ({ streams, names }) => {
        const held = heldUnder(streams, names);
        const letThrough = streams.filter(({ id, hasStarted }) => !hasStarted && !held.includes(id));
        const mayPass = new Set([...names, ...letThrough.flatMap(whatItWaitsFor)]);
        const started = streams.filter(({ hasStarted }) => hasStarted).map(({ id }) => id);

        expect(held.filter((id) => mayPass.has(id) || started.includes(id))).toEqual([]);
        expect(letThrough.filter(({ id }) => !mayPass.has(id))).toEqual([]);
        for (const { id } of letThrough) reached.add(names.includes(id) ? "named" : "waited for");
        if (held.length > 0 && names.length > 0) reached.add("held beside a name");
      }),
    );
    expect(reached.size).toBe(3);
  });

  it("is, under two drains, what one of them alone would hold", async () => {
    await fc.assert(
      fc.property(streamsAndNames, ({ streams, names, otherNames }) => {
        const heldByEither = new Set([...heldUnder(streams, names), ...heldUnder(streams, otherNames)]);
        expect(new Set(heldUnder(streams, names, otherNames))).toEqual(heldByEither);
      }),
    );
  });
});

describe("the names of a drain, followed over the streams that were read", () => {
  it("say each stream whose log is still to be read, once, and go on from it when it is", () => {
    const read = readAll([asked("three", ["two", "other"]), asked("other", ["two"])]);
    const first = followNamesAndParts(idsNamed("three"), read);
    expect(first.notRead).toEqual(["two"]);
    expect([...first.reached]).toEqual(["three", "two", "other"]);

    const then = followNamesAndParts(
      idsNamed("three"),
      new Map([...read, ...readAll([asked("two", ["one"])])]),
    );
    expect(then.notRead).toEqual(["one"]);
  });

  it("come to an end when two streams each wait for the other", () => {
    const circle = readAll([asked("one", ["two"]), asked("two", ["one"])]);
    expect(followNamesAndParts(idsNamed("one"), circle)).toEqual({
      reached: new Set(["one", "two"]),
      notRead: [],
    });
  });
});
