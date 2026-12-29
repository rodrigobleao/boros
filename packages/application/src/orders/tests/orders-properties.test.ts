import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Origin } from "../../ports.ts";
import { handClock } from "../../testing/clocks.ts";
import { testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  BLOG_OF_ACME,
  drainNaming,
  EVERY_SCOPE,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  ON_SHOP_OF_RIVAL,
  PAUSE,
  planStreamOf,
  readOrdersIn,
  SHOP_OF_ACME,
  SHOP_OF_RIVAL,
} from "../../testing/orders-to-hold-back.ts";
import { readStopsOf, stopQueue } from "../../testing/stopped-queues.ts";
import { giveOrderToHoldBack, liftOrderToHoldBack } from "../give-order.ts";
import { isOrderStanding, type OrderToHoldBack, type ScopeOfOrder } from "../order-to-hold-back.ts";
import { readWhatHoldsBackProject, type WhatHoldsBackProject } from "../what-holds-back.ts";

const STREAMS_OF_EACH_PROJECT: readonly [Origin, readonly string[]][] = [
  [SHOP_OF_ACME, ["sell-books", "sell-maps"]],
  [BLOG_OF_ACME, ["write-news"]],
  [SHOP_OF_RIVAL, ["sell-pens"]],
];

type Turn =
  | { readonly kind: "lift" | "pause"; readonly scope: ScopeOfOrder }
  | { readonly kind: "drain"; readonly scope: ScopeOfOrder; readonly names: readonly string[] };

const NAMES_IN_EACH_SCOPE: readonly { scope: ScopeOfOrder; names: string[] }[] = [
  { scope: ON_INSTALLATION, names: ["sell-books", "write-news", "sell-pens"] },
  { scope: ON_SHOP, names: ["sell-books", "sell-maps"] },
  { scope: ON_BLOG, names: ["write-news"] },
  { scope: ON_SHOP_OF_RIVAL, names: ["sell-pens"] },
];

const turn: fc.Arbitrary<Turn> = fc.constantFrom(...NAMES_IN_EACH_SCOPE).chain(({ scope, names }) =>
  fc.oneof(
    fc.record({ kind: fc.constantFrom("lift" as const, "pause" as const), scope: fc.constant(scope) }),
    fc.record({
      kind: fc.constant("drain" as const),
      scope: fc.constant(scope),
      names: fc.subarray(names),
    }),
  ),
);

async function installationWithStoppedQueue() {
  const [store, clock] = [new MemoryStore(), handClock()];
  const app = testApplication({ store, clock });
  for (const [origin, names] of STREAMS_OF_EACH_PROJECT)
    for (const name of names) await planStreamOf(app, origin, name);
  await stopQueue(app);
  const readAll = async () => {
    const orders = new Map<ScopeOfOrder, OrderToHoldBack[]>();
    for (const scope of EVERY_SCOPE) orders.set(scope, await readOrdersIn(store, scope));
    return orders;
  };
  const readWhatIsNoOrder = async () => ({ stops: await readStopsOf(app), events: [...store.allEvents()] });
  return { app, store, clock, readAll, readWhatIsNoOrder };
}

type Installation = Awaited<ReturnType<typeof installationWithStoppedQueue>>;

function takeTurn({ app }: Installation, taken: Turn, nameInReverse = false): Promise<unknown> {
  switch (taken.kind) {
    case "lift":
      return liftOrderToHoldBack(app, taken.scope);
    case "pause":
      return giveOrderToHoldBack(app, taken.scope, PAUSE);
    case "drain": {
      const names = nameInReverse ? taken.names.toReversed() : taken.names;
      return giveOrderToHoldBack(app, taken.scope, drainNaming(...names));
    }
  }
}

function sayWhatStands(orders: readonly OrderToHoldBack[]): string[] {
  return orders
    .filter(isOrderStanding)
    .map((order) => (order.kind === "drain" ? `drain ${order.streams.toSorted().join(" ")}` : order.kind));
}

function sayWhatShouldStand(taken: Turn): string[] {
  if (taken.kind === "lift") return [];
  return [taken.kind === "drain" ? `drain ${taken.names.toSorted().join(" ")}` : taken.kind];
}

const EVERY_PROJECT = [
  { scope: ON_SHOP, origin: SHOP_OF_ACME },
  { scope: ON_BLOG, origin: BLOG_OF_ACME },
  { scope: ON_SHOP_OF_RIVAL, origin: SHOP_OF_RIVAL },
];

const HELD_BY_LAST_TURNS: Readonly<Record<string, string>> = {
  "lift lift": "nothing",
  "drain lift": "1 drain",
  "drain drain": "2 drain",
  "lift pause": "1 pause",
  "drain pause": "1 pause",
  "pause pause": "2 pause",
};

function lastKindOfTurn(turns: readonly Turn[], scope: ScopeOfOrder): Turn["kind"] {
  return turns.findLast((taken) => taken.scope === scope)?.kind ?? "lift";
}

function sayWhatHoldsBack(held: WhatHoldsBackProject): string {
  switch (held.kind) {
    case "nothing":
      return "nothing";
    case "pause":
      return `${held.pauses.length} pause`;
    case "drain":
      return `${held.drains.length} drain`;
  }
}

describe("any sequence of orders and lifts", () => {
  it("leaves the last order of each scope standing alone, the same when done twice, and touches no other scope and no stopped queue", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 12 }), async (turns) => {
        const installation = await installationWithStoppedQueue();
        const { clock, readAll, readWhatIsNoOrder } = installation;
        const noOrderAtStart = await readWhatIsNoOrder();
        for (const taken of turns) {
          const before = await readAll();
          clock.advance(1);
          await takeTurn(installation, taken);
          const after = await readAll();
          const [own, ownBefore] = [after.get(taken.scope) ?? [], before.get(taken.scope) ?? []];

          expect(sayWhatStands(own)).toEqual(sayWhatShouldStand(taken));
          expect(new Map([...after, [taken.scope, ownBefore]])).toEqual(before);
          const endedBefore = ownBefore.filter((order) => !isOrderStanding(order));
          expect(own.slice(0, endedBefore.length)).toEqual(endedBefore);
          expect(own.length).toBeGreaterThanOrEqual(ownBefore.length);
          reached.add(`${ownBefore.some(isOrderStanding) ? "one stood" : "none stood"}, ${taken.kind}`);

          clock.advance(1);
          await takeTurn(installation, taken, true);
          expect(await readAll()).toEqual(after);
        }
        expect(await readWhatIsNoOrder()).toEqual(noOrderAtStart);
      }),
    );
    expect(reached.size).toBe(6);
  });

  it("holds back each project by a pause of either scope, and else by the drains of both", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.asyncProperty(fc.array(turn, { maxLength: 20 }), async (turns) => {
        const installation = await installationWithStoppedQueue();
        for (const taken of turns) await takeTurn(installation, taken);
        for (const { scope, origin } of EVERY_PROJECT) {
          const last = [lastKindOfTurn(turns, ON_INSTALLATION), lastKindOfTurn(turns, scope)];
          const held = await installation.store.transaction((tx) => readWhatHoldsBackProject(tx, origin));
          expect(sayWhatHoldsBack(held)).toBe(HELD_BY_LAST_TURNS[last.toSorted().join(" ")]);
          reached.add(last.join(" "));
        }
      }),
    );
    expect(reached.size).toBe(9);
  });
});
