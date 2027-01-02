import { describe, expect, it } from "vitest";
import { readKnown } from "../../testing/batches-kept.ts";
import { CALLS_OF_A_LOCAL_ROUND } from "../../testing/calls.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import {
  filesOfStreams,
  keepTrunkFromBeingRead,
  letStreamsEnterTogether,
  readFilesOf,
  readStanding,
  type ShopToPut,
  THREE,
} from "../../testing/put-in-batch.ts";
import { statusOf, tell } from "../../testing/requests.ts";

const LOOKED_AT_PLACE = 1;
const MOVED = 1;
const PUT_AND_JUDGED = MOVED + LOOKED_AT_PLACE + CALLS_OF_A_LOCAL_ROUND + LOOKED_AT_PLACE;
const TAKEN_BACK = 1;
const NOTICE = 1;
const TRUNK_NOT_READ = 1;

async function gatherWithoutJudging(
  asked?: Parameters<typeof letStreamsEnterTogether>[0],
): Promise<ShopToPut> {
  const shop = await letStreamsEnterTogether(asked);
  keepTrunkFromBeingRead(shop.app);
  return shop;
}

async function readWhatIsLeft({ app, checks, putWhole }: ShopToPut) {
  const standing = await readStanding(app);
  const streams = await Promise.all(
    THREE.map(async (id) => ({
      kinds: await kindsInLogOf(app, id),
      status: (await statusOf(app, id)).status,
      files: readFilesOf(app, id),
    })),
  );
  return { standing, streams, judged: checks.judged.length, putWhole: [...putWhole], trunk: app.world.trunk };
}

const LIVES = [
  {
    what: "three streams are put one on the other",
    prepare: () => gatherWithoutJudging(),
    calls: LOOKED_AT_PLACE + 2 * PUT_AND_JUDGED + TRUNK_NOT_READ,
    standing: THREE,
  },
  {
    what: "the second clashes and the third goes on the first",
    prepare: () => gatherWithoutJudging({ changeSharedFile: [first, second] }),
    calls: LOOKED_AT_PLACE + MOVED + PUT_AND_JUDGED + TRUNK_NOT_READ,
    standing: [first, third],
  },
  {
    what: "the second was cancelled, and the others are put again",
    prepare: async () => {
      const shop = await gatherWithoutJudging();
      await shop.goOn();
      await tell(shop.app, second, { type: "CancelStream" });
      return shop;
    },
    calls: NOTICE + TAKEN_BACK + 2 * PUT_AND_JUDGED + TRUNK_NOT_READ,
    standing: [third, first],
  },
];

describe.each(LIVES)("the process dying at any call while $what", ({ prepare, calls, standing }) => {
  it("dies at every call that the work makes: none is left out", async () => {
    const shop = await prepare();
    expect(await callsIn(shop.startBoros("first"), shop.goOn)).toBe(calls);
    expect((await readStanding(shop.app)).standing).toEqual(standing);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: a new process ends as one that lived",
    async (death) => {
      const lived = await prepare();
      await lived.goOn();
      const shop = await prepare();
      const dying = mortal(shop.startBoros("first"), death);
      await Promise.race([shop.goOn(dying.app), dying.died]);
      await dying.atRest();
      const { memory } = shop.app.world;
      const marked = (await readKnown(shop.app))?.batch.putOnAnother ?? [];
      const headOfFirst = memory.headOf(first);
      for (const id of [second, third]) {
        const isOnFirst = memory.repository.isAncestor(headOfFirst, memory.headOf(id));
        if (isOnFirst) expect(marked).toContain(id);
      }

      await shop.goOn(shop.startBoros("second"));
      expect(await readWhatIsLeft(shop)).toEqual(await readWhatIsLeft(lived));
      for (const [index, id] of standing.entries())
        expect(readFilesOf(shop.app, id)).toEqual(filesOfStreams(...standing.slice(0, index + 1)));
    },
  );
});
