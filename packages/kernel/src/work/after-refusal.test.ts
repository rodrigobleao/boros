import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { apply } from "../testing/walk.ts";
import { findFirstRefusedNameInAfter } from "./after.ts";
import { type After, MAX_AFTER_STREAMS } from "./plan.ts";
import { ABSENT } from "./state.ts";

const named = (name: string) => StreamIdSchema.parse(name);
const [books, maps, pens, inks] = [named("books"), named("maps"), named("pens"), named("inks")];

const NAMES = Array.from({ length: 6 }, (_, place) => named(`stream-${place}`));
const anyName = fc.constantFrom(...NAMES);
const anyAfter = fc.uniqueArray(anyName, { minLength: 1, maxLength: MAX_AFTER_STREAMS });

type Request = { readonly stream: StreamId; readonly after: After | undefined };
const anyRequest: fc.Arbitrary<Request> = fc.record({
  stream: anyName,
  after: fc.option(fc.oneof(fc.uniqueArray(anyName, { minLength: 1, maxLength: 2 }), anyAfter), {
    nil: undefined,
  }),
});

function openStreamsOfAcceptedRequests(requests: readonly Request[]): Map<StreamId, readonly StreamId[]> {
  const opened = new Map<StreamId, readonly StreamId[]>();
  for (const { stream, after } of requests) {
    if (after && findFirstRefusedNameInAfter(after, stream, new Set(opened.keys())) !== undefined) continue;
    if (opened.has(stream)) continue;
    const [opening] = apply(ABSENT, { type: "OpenStream", intent: "Sell books.", after }, TEST_POLICY).events;
    if (opening?.type !== "StreamOpened") throw new Error(`The request of ${stream} opened no stream.`);
    opened.set(stream, opening.after ?? []);
  }
  return opened;
}

function streamsReachedFrom(
  start: StreamId,
  edges: ReadonlyMap<StreamId, readonly StreamId[]>,
): ReadonlySet<StreamId> {
  const reached = new Set<StreamId>();
  const left = [...(edges.get(start) ?? [])];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    if (reached.has(next)) continue;
    reached.add(next);
    left.push(...(edges.get(next) ?? []));
  }
  return reached;
}

describe("the names that a request may not come after", () => {
  it("are its own stream and the ones of no stream, and the first of them is told", () => {
    const existing = new Set([books, maps]);
    expect(findFirstRefusedNameInAfter([books, maps], pens, existing)).toBeUndefined();
    expect(findFirstRefusedNameInAfter([books, inks, pens], pens, existing)).toBe("inks");
    expect(findFirstRefusedNameInAfter([maps, pens, inks], pens, existing)).toBe("pens");
    expect(findFirstRefusedNameInAfter([books], pens, new Set())).toBe("books");
  });

  it("always hold the stream of the request, whether a stream has that name already or not", async () => {
    await fc.assert(
      fc.property(anyName, anyAfter, fc.uniqueArray(anyName), (stream, others, existing) => {
        const after = others.includes(stream) ? others : [...others.slice(1), stream];
        expect(findFirstRefusedNameInAfter(after, stream, new Set(existing))).toBeDefined();
        expect(findFirstRefusedNameInAfter([stream], stream, new Set(existing))).toBe(stream);
      }),
    );
  });

  it("leave no sequence of requests that builds a cycle, whatever each one names", async () => {
    await fc.assert(
      fc.property(fc.array(anyRequest, { maxLength: 40 }), (requests) => {
        const opened = openStreamsOfAcceptedRequests(requests);
        for (const stream of opened.keys()) {
          const reached = streamsReachedFrom(stream, opened);
          expect(reached.has(stream)).toBe(false);
          for (const name of reached) expect(opened.has(name)).toBe(true);
        }
      }),
    );
  });

  it("do not keep a request from coming after streams that come after others", () => {
    const opened = openStreamsOfAcceptedRequests([
      { stream: books, after: [maps] },
      { stream: maps, after: undefined },
      { stream: books, after: [maps] },
      { stream: maps, after: [books] },
      { stream: pens, after: [books, maps] },
    ]);
    expect([...opened]).toEqual([
      [maps, []],
      [books, [maps]],
      [pens, [books, maps]],
    ]);
  });
});
