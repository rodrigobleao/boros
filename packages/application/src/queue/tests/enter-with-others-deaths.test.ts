import { describe, expect, it } from "vitest";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import {
  type EnteringShop,
  expectToHaveEnteredTogether,
  isTransactionOfPassedBatch,
  letBatchEnter,
  workAndActOnceAfterTransaction,
} from "../../testing/entering-batch.ts";
import { first } from "../../testing/entry-line.ts";
import { readKindsOfEach } from "../../testing/judged-batch.ts";
import { readStanding, THREE } from "../../testing/put-in-batch.ts";

const RECORDS_OPENED = THREE.length;
const LAST_OFFERED = 1;
const TRUNK_MOVED = 1;
const LOOKED_FOR_IN_TRUNK = THREE.length - 1;
const MERGED = 1;
const NOTICE_SENT = 1;
const TRUNK_READ = 1;
const CALLS_OF_AN_ENTRY =
  RECORDS_OPENED +
  LAST_OFFERED +
  TRUNK_MOVED +
  LOOKED_FOR_IN_TRUNK +
  THREE.length * (MERGED + NOTICE_SENT + TRUNK_READ);

async function beginToEnter(): Promise<EnteringShop> {
  const shop = await letBatchEnter(THREE);
  shop.beforeTrunkMoves = async () => {
    throw new Error("The remote did not answer.");
  };
  await shop.goOn();
  shop.beforeTrunkMoves = async () => undefined;
  expect((await readStanding(shop.app)).stage).toBe("entering");
  return shop;
}

describe("the process dying while the streams of a batch enter", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const shop = await beginToEnter();
    expect(await callsIn(shop.startBoros("first"), shop.goOn)).toBe(CALLS_OF_AN_ENTRY);
    await expectToHaveEnteredTogether(shop, THREE);
  });

  it.each(everyDeath(CALLS_OF_AN_ENTRY))(
    "at call $atCall, $moment it took effect: the trunk moved once and each is merged once, in order",
    async (death) => {
      const lived = await beginToEnter();
      await lived.goOn();
      const shop = await beginToEnter();
      const dying = mortal(shop.startBoros("first"), death);
      await Promise.race([shop.goOn(dying.app), dying.died]);
      await dying.atRest();
      await shop.goOn(shop.startBoros("second"));
      await expectToHaveEnteredTogether(shop, THREE);
      expect(await readKindsOfEach(shop.app, THREE)).toEqual(await readKindsOfEach(lived.app, THREE));
      expect(await shop.app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
    },
  );

  it("after any transaction between the pass and the beginning: a new process ends as one that lived", async () => {
    const lived = await letBatchEnter(THREE);
    await lived.goOn();
    const moments: boolean[] = [];
    while (moments.at(-1) !== false) {
      const shop = await letBatchEnter(THREE);
      const { promise: died, resolve: die } = Promise.withResolvers<{ readonly hasActed: boolean }>();
      const isMoment = isTransactionOfPassedBatch(shop.app, moments.length + 1);
      const working = workAndActOnceAfterTransaction(shop, isMoment, () => {
        die({ hasActed: true });
        return new Promise<never>(() => {});
      });
      moments.push((await Promise.race([working, died])).hasActed);
      await shop.goOn(shop.startBoros("second"));
      await expectToHaveEnteredTogether(shop, THREE);
      expect(shop.judgements).toEqual(lived.judgements);
      expect(await readKindsOfEach(shop.app, [first])).toEqual(await readKindsOfEach(lived.app, [first]));
    }
    expect(moments.length).toBeGreaterThan(3);
  });
});
