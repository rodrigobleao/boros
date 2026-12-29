import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import type { StreamCommand } from "../../state/commands.ts";
import type { StreamEvent } from "../../state/events.ts";
import {
  ABSENT,
  canWaitOnNamedStreams,
  isCancelledOrToldToStop,
  type StreamState,
} from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { MERGED, parkedFor, QUEUED, READY, UNREADABLE } from "../../testing/named-streams.ts";
import { cancel, cancelled, resume, start, told } from "../../testing/telling.ts";
import { apply } from "../../testing/walk.ts";
import { findFirstRefusedNameInAfter, findNameInAfterReachingReplaced } from "../after.ts";
import { type After, MAX_AFTER_STREAMS, ParkReasonSchema } from "../plan.ts";

const named = (name: string) => StreamIdSchema.parse(name);
const [books, maps, pens, inks] = [named("books"), named("maps"), named("pens"), named("inks")];

const NAMES = Array.from({ length: 6 }, (_, place) => named(`stream-${place}`));
const anyName = fc.constantFrom(...NAMES);
const anyAfter = fc.uniqueArray(anyName, { minLength: 1, maxLength: MAX_AFTER_STREAMS });

type Request = {
  readonly stream: StreamId;
  readonly after?: After | undefined;
  readonly replaces?: StreamId | undefined;
};
type Order = { readonly told: StreamId; readonly command: StreamCommand };
type Opened = { readonly state: StreamState; readonly names: readonly StreamId[] };

const anyRequest: fc.Arbitrary<Request> = fc.record({
  stream: anyName,
  after: fc.option(fc.oneof(fc.uniqueArray(anyName, { minLength: 1, maxLength: 2 }), anyAfter), {
    nil: undefined,
  }),
});

type Draw = {
  readonly told: StreamCommand | undefined;
  readonly place: number;
  readonly after: readonly number[];
  readonly isReplacement: boolean;
};
const endOfNamed: StreamCommand = { type: "AfterEnded", cameAfter: books, how: "cancelled" };
const anyDraw: fc.Arbitrary<Draw> = fc.record({
  told: fc.constantFrom(undefined, undefined, undefined, cancel, cancel, resume, start, endOfNamed),
  place: fc.nat(),
  after: fc.array(fc.nat(), { maxLength: 2 }),
  isReplacement: fc.boolean(),
});

function applyEventToNames(names: readonly StreamId[], event: StreamEvent): readonly StreamId[] {
  if (event.type === "StreamOpened") return event.after ?? [];
  if (event.type === "PlanningStarted") return [];
  if (event.type !== "AfterReplaced") return names;
  return names.map((name) => (name === event.replaced ? event.replacement : name));
}

function tellOneStream(opened: Map<StreamId, Opened>, stream: StreamId, command: StreamCommand): void {
  const { state, names } = opened.get(stream) ?? { state: ABSENT, names: [] };
  const turn = apply(state, command, TEST_POLICY);
  opened.set(stream, { state: turn.after, names: turn.events.reduce(applyEventToNames, names) });
}

const namesOfEach = (opened: ReadonlyMap<StreamId, Opened>): Map<StreamId, readonly StreamId[]> =>
  new Map([...opened].map(([stream, { names }]) => [stream, names]));

function isRequestTaken(
  { stream, after = [], replaces }: Request,
  opened: ReadonlyMap<StreamId, Opened>,
): boolean {
  if (findFirstRefusedNameInAfter(after, stream, new Set(opened.keys())) !== undefined) return false;
  if (replaces === undefined) return !opened.has(stream);
  if (!isCancelledOrToldToStop(opened.get(replaces)?.state ?? ABSENT)) return false;
  if (findNameInAfterReachingReplaced(after, replaces, namesOfEach(opened)) !== undefined) return false;
  return !opened.has(stream);
}

function carryOutRequest(opened: Map<StreamId, Opened>, request: Request): void {
  if (!isRequestTaken(request, opened)) return;
  const { stream, after, replaces } = request;
  tellOneStream(opened, stream, { type: "OpenStream", intent: "Sell books.", after });
  if (replaces === undefined) return;
  const waiting = [...opened].filter(
    ([, { state, names }]) => canWaitOnNamedStreams(state) && names.includes(replaces),
  );
  for (const [name] of waiting) {
    tellOneStream(opened, name, { type: "ReplaceAfter", replaced: replaces, replacement: stream });
  }
}

function carryOutTurn(opened: Map<StreamId, Opened>, turn: Request | Order): void {
  if ("stream" in turn) carryOutRequest(opened, turn);
  else if (opened.has(turn.told)) tellOneStream(opened, turn.told, turn.command);
}

function carryOutRequestsAndOrders(turns: readonly (Request | Order)[]): Map<StreamId, Opened> {
  const opened = new Map<StreamId, Opened>();
  for (const turn of turns) carryOutTurn(opened, turn);
  return opened;
}

function turnOfDraw(draw: Draw, opened: ReadonlyMap<StreamId, Opened>): Request | Order {
  const names = [...opened.keys()];
  const nameAt = (place: number, among: readonly StreamId[]) => among.slice(place % (among.length || 1))[0];
  const told = nameAt(draw.place, names);
  if (draw.told !== undefined && told !== undefined) return { told, command: draw.told };
  const cancelledNames = names.filter((name) => isCancelledOrToldToStop(opened.get(name)?.state ?? ABSENT));
  const after = [...new Set(draw.after.flatMap((place) => nameAt(place, names) ?? []))];
  return {
    stream: named(`stream-${names.length}`),
    after: after.length === 0 ? undefined : after,
    replaces: draw.isReplacement ? nameAt(draw.place, cancelledNames) : undefined,
  };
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

function expectNoCycle(edges: ReadonlyMap<StreamId, readonly StreamId[]>): void {
  for (const stream of edges.keys()) {
    const reached = streamsReachedFrom(stream, edges);
    expect(reached.has(stream)).toBe(false);
    for (const name of reached) expect(edges.has(name)).toBe(true);
  }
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
        expectNoCycle(namesOfEach(carryOutRequestsAndOrders(requests)));
      }),
    );
  });

  it("do not keep a request from coming after streams that come after others", () => {
    const opened = carryOutRequestsAndOrders([
      { stream: books, after: [maps] },
      { stream: maps },
      { stream: books, after: [maps] },
      { stream: maps, after: [books] },
      { stream: pens, after: [books, maps] },
    ]);
    expect([...namesOfEach(opened)]).toEqual([
      [maps, []],
      [books, [maps]],
      [pens, [books, maps]],
    ]);
  });
});

describe("the name that a request may not come after because of the stream it replaces", () => {
  const waits = new Map([
    [maps, [inks, books]],
    [pens, [maps]],
    [inks, []],
  ]);

  it("is that stream, or the first that comes after it through any line of streams that have not started", () => {
    expect(findNameInAfterReachingReplaced([books], books, new Map())).toBe("books");
    expect(findNameInAfterReachingReplaced([inks, maps, pens], books, waits)).toBe("maps");
    expect(findNameInAfterReachingReplaced([inks, pens, maps], books, waits)).toBe("pens");
  });

  it("is none when no stream that it names leads to the one replaced", () => {
    expect(findNameInAfterReachingReplaced([inks], books, waits)).toBeUndefined();
    expect(findNameInAfterReachingReplaced([books, inks], maps, waits)).toBeUndefined();
    expect(findNameInAfterReachingReplaced([], books, waits)).toBeUndefined();
  });

  it("is found, or not, also among streams that wait on each other already", () => {
    const circle = new Map([
      [maps, [pens]],
      [pens, [maps]],
    ]);
    expect(findNameInAfterReachingReplaced([maps], books, circle)).toBeUndefined();
    expect(findNameInAfterReachingReplaced([books, maps], pens, circle)).toBe("maps");
  });
});

describe("a stream that a request may replace", () => {
  it.each(ParkReasonSchema.options)("is one that is parked for %s only when that is cancelled", (reason) => {
    expect(isCancelledOrToldToStop(parkedFor(reason))).toBe(reason === "cancelled");
  });

  it("is one that was told to stop, and one that was cancelled on top of another park", () => {
    const stopping = told(TEST_POLICY, READY, start, cancel).after;
    expect(stopping.status).toBe("stopping");
    expect(isCancelledOrToldToStop(stopping)).toBe(true);
    expect(isCancelledOrToldToStop(cancelled(TEST_POLICY, parkedFor("after_ended")))).toBe(true);
  });

  it("is none that does not exist, waits, is at work, is merged or cannot be read", () => {
    const running = told(TEST_POLICY, READY, start).after;
    expect(running.status).toBe("running");
    for (const state of [ABSENT, QUEUED, READY, running, MERGED, UNREADABLE]) {
      expect(isCancelledOrToldToStop(state)).toBe(false);
    }
  });
});

describe("requests that replace streams, among others that do not and orders to stop, go on and start", () => {
  it("build no cycle, whatever each one names and whichever stream is cancelled, taken up again or started", async () => {
    await fc.assert(
      fc.property(fc.array(anyDraw, { maxLength: 40, size: "max" }), (draws) => {
        const opened = new Map<StreamId, Opened>();
        for (const draw of draws) carryOutTurn(opened, turnOfDraw(draw, opened));
        expectNoCycle(namesOfEach(opened));
      }),
    );
  });

  it("move the streams that wait to the new name, and are refused where that would close a circle", () => {
    const opened = carryOutRequestsAndOrders([
      { stream: books },
      { stream: maps, after: [books] },
      { stream: pens, after: [maps] },
      { told: books, command: cancel },
      { stream: inks, after: [pens], replaces: books },
      { stream: inks, replaces: books },
    ]);
    expect([...namesOfEach(opened)]).toEqual([
      [books, []],
      [maps, [inks]],
      [pens, [maps]],
      [inks, []],
    ]);
  });

  it("are refused also when the line to the one replaced goes through a stream that was cancelled before it started", () => {
    const opened = carryOutRequestsAndOrders([
      { stream: books },
      { stream: maps, after: [books] },
      { stream: pens, after: [maps] },
      { told: pens, command: cancel },
      { told: books, command: cancel },
      { stream: inks, after: [pens], replaces: books },
      { told: pens, command: resume },
    ]);
    expect(namesOfEach(opened).get(maps)).toEqual([books]);
    expect(opened.has(inks)).toBe(false);
  });
});
