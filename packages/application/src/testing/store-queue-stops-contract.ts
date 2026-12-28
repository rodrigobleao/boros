import { InstantSchema, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { CursorSchema } from "../log/cursor.ts";
import type { Awaitable, WorkStore } from "../ports.ts";
import { type QueueStop, QueueStopSchema } from "../queue/queue-stop.ts";

const SHOP_OF_ACME = { organization: "acme", project: "shop" };
const BLOG_OF_ACME = { organization: "acme", project: "blog" };
const SHOP_OF_RIVAL = { organization: "rival", project: "shop" };

const stream = (id: string) => StreamIdSchema.parse(id);
const at = (ms: number) => InstantSchema.parse(ms);
const END_OF_LOG = CursorSchema.parse(12);

function standingStop(id: string, origin = SHOP_OF_ACME): QueueStop {
  return QueueStopSchema.parse({
    id,
    ...origin,
    gate: "install",
    firstLines: `It ended with code 134.\nAborted while ${id} was read`,
    streams: ["sell-books", "sell-maps"],
    since: 5,
  });
}

function endedStop(id: string, origin = SHOP_OF_ACME): QueueStop {
  const ended = { at: at(9), cursor: END_OF_LOG, resumed: [stream("sell-books")] };
  return { ...standingStop(id, origin), ended };
}

const recordStops = (store: WorkStore, ...stops: QueueStop[]) =>
  store.transaction(async (tx) => {
    for (const stop of stops) await tx.recordQueueStop(stop);
  });
const replaceStops = (store: WorkStore, ...stops: QueueStop[]) =>
  store.transaction(async (tx) => {
    for (const stop of stops) await tx.replaceQueueStop(stop);
  });
const stopsIn = (store: WorkStore, origin = standingStop("any")) =>
  store.transaction((tx) => tx.queueStopsOf(origin));

export function describeQueueStops(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the record of the stops of the queue of a project`, () => {
    it("has no stop while nothing was recorded, however often it is asked", async () => {
      const store = await open();
      expect(await stopsIn(store)).toEqual([]);
      expect(await stopsIn(store)).toEqual([]);
      await store.close();
    });

    it("gives the stops of a project in the order they were recorded, and only those", async () => {
      const store = await open();
      await recordStops(store, endedStop("stop-c"), endedStop("stop-a"));
      await recordStops(store, standingStop("stop-c", BLOG_OF_ACME), standingStop("stop-c", SHOP_OF_RIVAL));
      await recordStops(store, standingStop("stop-b"));

      const ofShop = [endedStop("stop-c"), endedStop("stop-a"), standingStop("stop-b")];
      expect(await stopsIn(store)).toEqual(ofShop);
      expect(await stopsIn(store)).toEqual(ofShop);
      for (const origin of [BLOG_OF_ACME, SHOP_OF_RIVAL]) {
        const only = standingStop("stop-c", origin);
        expect(await stopsIn(store, only)).toEqual([only]);
      }
      await store.close();
    });

    it("keeps one record of a stop that is recorded twice, the first, and does not fail", async () => {
      const store = await open();
      const stop = standingStop("stop-a");
      await recordStops(store, stop);
      await recordStops(store, stop, { ...stop, since: at(7) });
      expect(await stopsIn(store)).toEqual([stop]);
      await store.close();
    });

    it("leaves a stop that ended as it ended when it is recorded again", async () => {
      const store = await open();
      await recordStops(store, standingStop("stop-a"));
      await replaceStops(store, endedStop("stop-a"));
      await recordStops(store, standingStop("stop-a"));
      expect(await stopsIn(store)).toEqual([endedStop("stop-a")]);
      await store.close();
    });

    it("changes nothing when another is recorded while one stands, and records it once that one ended", async () => {
      const store = await open();
      await recordStops(store, standingStop("stop-a"));
      await recordStops(store, standingStop("stop-b"), endedStop("stop-c"));
      expect(await stopsIn(store)).toEqual([standingStop("stop-a")]);

      await replaceStops(store, endedStop("stop-a"));
      await recordStops(store, standingStop("stop-b"));
      expect(await stopsIn(store)).toEqual([endedStop("stop-a"), standingStop("stop-b")]);
      await store.close();
    });

    it("replaces the record of a stop in its place, with all that happened to it, the same when asked twice", async () => {
      const store = await open();
      await recordStops(store, endedStop("stop-b"), standingStop("stop-a"));
      const told: QueueStop = {
        ...standingStop("stop-a"),
        lastRehearsalNotPassedAt: at(6),
        ownerToldAt: at(7),
        lastNoticeNotTakenAt: at(6),
        ownStream: stream("mend-the-install"),
      };
      await replaceStops(store, told);
      await replaceStops(store, told);
      expect(await stopsIn(store)).toEqual([endedStop("stop-b"), told]);

      const ended: QueueStop = {
        ...told,
        ended: { at: at(9), cursor: END_OF_LOG, resumed: [stream("sell-maps"), stream("sell-books")] },
      };
      const endedOfFirst: QueueStop = { ...endedStop("stop-b"), ownerToldAt: at(8) };
      await replaceStops(store, ended, endedOfFirst);
      await replaceStops(store, ended, endedOfFirst);
      expect(await stopsIn(store)).toEqual([endedOfFirst, ended]);
      await store.close();
    });

    it("replaces nothing of another project, and records no stop that it does not know", async () => {
      const store = await open();
      const everywhere = [SHOP_OF_ACME, BLOG_OF_ACME, SHOP_OF_RIVAL];
      await recordStops(store, ...everywhere.map((origin) => standingStop("stop-a", origin)));
      await replaceStops(store, endedStop("stop-a"), endedStop("stop-b"));

      expect(await stopsIn(store)).toEqual([endedStop("stop-a")]);
      for (const origin of [BLOG_OF_ACME, SHOP_OF_RIVAL]) {
        const untouched = standingStop("stop-a", origin);
        expect(await stopsIn(store, untouched)).toEqual([untouched]);
      }
      await store.close();
    });

    it("lets no replacement make a second stop stand, and still replaces the record of one that ended", async () => {
      const store = await open();
      const both = [endedStop("stop-a"), standingStop("stop-b")];
      await recordStops(store, ...both);
      await replaceStops(store, standingStop("stop-a"));
      expect(await stopsIn(store)).toEqual(both);

      const toldOfEnded: QueueStop = { ...endedStop("stop-a"), ownerToldAt: at(8) };
      await replaceStops(store, toldOfEnded);
      expect(await stopsIn(store)).toEqual([toldOfEnded, standingStop("stop-b")]);
      await store.close();
    });

    it("records and replaces nothing in a transaction that fails halfway", async () => {
      const store = await open();
      await recordStops(store, standingStop("stop-a"));
      const cut = new Error("The process died after the stops were written.");
      const failing = store.transaction(async (tx) => {
        await tx.replaceQueueStop(endedStop("stop-a"));
        await tx.recordQueueStop(standingStop("stop-b"));
        expect(await tx.queueStopsOf(standingStop("any"))).toEqual([
          endedStop("stop-a"),
          standingStop("stop-b"),
        ]);
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await stopsIn(store)).toEqual([standingStop("stop-a")]);
      await store.close();
    });

    it("leaves out a stop that cannot be read, which holds its id and keeps no other from being recorded", async () => {
      const store = await open();
      const spoiled = { ...standingStop("stop-b"), firstLines: "x".repeat(MAX_GATE_DETAIL_CHARS + 1) };
      await recordStops(store, endedStop("stop-a"), spoiled);
      expect(await stopsIn(store)).toEqual([endedStop("stop-a")]);

      await recordStops(store, standingStop("stop-b"));
      expect(await stopsIn(store)).toEqual([endedStop("stop-a")]);
      await recordStops(store, standingStop("stop-c"));
      expect(await stopsIn(store)).toEqual([endedStop("stop-a"), standingStop("stop-c")]);
      await store.close();
    });

    it("finds the same stops after a process starts again, and goes on from them", async () => {
      const before = await open();
      const told: QueueStop = { ...standingStop("stop-a"), ownerToldAt: at(6) };
      await recordStops(before, endedStop("stop-b"), standingStop("stop-a"));
      await replaceStops(before, told);

      const store = await again(before);
      expect(await stopsIn(store)).toEqual([endedStop("stop-b"), told]);
      await recordStops(store, standingStop("stop-a"), standingStop("stop-c"));
      expect(await stopsIn(store)).toEqual([endedStop("stop-b"), told]);
      await replaceStops(store, endedStop("stop-a"));
      await recordStops(store, standingStop("stop-c"));
      expect(await stopsIn(store)).toEqual([
        endedStop("stop-b"),
        endedStop("stop-a"),
        standingStop("stop-c"),
      ]);
      await store.close();
    });
  });
}
