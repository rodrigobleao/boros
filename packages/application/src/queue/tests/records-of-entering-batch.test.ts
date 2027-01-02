import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeEntry, letBatchEnter, readEntriesInLog } from "../../testing/entering-batch.ts";
import { first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import { THREE } from "../../testing/put-in-batch.ts";
import { FakeRecords } from "../../testing/records.ts";
import { historyOf } from "../../testing/requests.ts";

describe("the pull requests of streams that enter together", () => {
  it("are opened before the trunk moves, in the order of the line, and start one round at the remote", async () => {
    const shop = await letBatchEnter(THREE);
    const { app, records } = shop;
    const { candidates, memory } = app.world;
    const [offersBefore, openedBefore] = [candidates.offered.length, records.asked.length];
    const thereBefore = [first, second].map((id) => memory.offered(id));
    const openedAtMove: StreamId[] = [];
    shop.beforeTrunkMoves = async () => {
      openedAtMove.push(...records.asked.slice(openedBefore).map(({ stream }) => stream));
      expect([first, second].map((id) => memory.offered(id))).toEqual(thereBefore);
    };
    await shop.goOn();

    expect(openedAtMove).toEqual(THREE);
    expect(records.asked.slice(openedBefore)).toMatchObject(
      THREE.map((stream) => ({ stream, commit: shop.heads.get(stream), head: `boros/checks/${stream}` })),
    );
    expect(new Set(candidates.offered.slice(offersBefore))).toEqual(new Set([shop.heads.get(third)]));
    for (const stream of THREE) {
      const bodies = (await historyOf(app, stream)).map(({ body }) => body);
      expect(bodies).toContainEqual({ type: "ChangeRecorded", record: FakeRecords.placeOf(stream) });
      const kinds = await kindsInLogOf(app, stream);
      expect(kinds.indexOf("ChangeRecorded")).toBeLessThan(kinds.indexOf("StreamMerged"));
    }
    expect(records.closings).toEqual([]);
  });

  it("stop nothing when one cannot be opened: all enter, and the log of that one names none", async () => {
    const shop = await letBatchEnter(THREE);
    const { app, records } = shop;
    records.onOpen = ({ stream }) => {
      if (stream === second) throw new Error("GitHub answered 422.");
    };
    const told: string[] = [];
    app.troubles.hearEachTelling((_, wrong) => told.push(...wrong));
    await shop.goOn();
    expect(await readEntriesInLog(app)).toEqual(THREE.map((id) => describeEntry(shop, id, THREE)));
    expect(told).toEqual([
      "The change of the stream stream-2 goes on to the trunk, and its record at the forge could not be opened or brought up to date. GitHub answered 422.",
    ]);
    const recorded = await Promise.all(THREE.map((id) => kindsInLogOf(app, id)));
    expect(recorded.map((kinds) => kinds.includes("ChangeRecorded"))).toEqual([true, false, true]);
  });
});
