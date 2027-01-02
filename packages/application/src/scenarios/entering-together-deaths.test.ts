import { describe, expect, it } from "vitest";
import {
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS_FOR_A_BATCH,
  CALLS_OF_AN_UNHELD_ROUND_FOR_A_BATCH,
  CALLS_THAT_SEE_WHAT_A_BATCH_LACKS,
} from "../testing/calls.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { readEntriesInLog } from "../testing/entering-batch.ts";
import {
  ahead,
  EVERY_CHECK,
  nameStreams,
  openShopBehindOne,
  type ShopBehindOne,
} from "../testing/entries-watched.ts";
import { readKindsOfEach } from "../testing/judged-batch.ts";

const BATCH = [ahead, ...nameStreams(2)];
const LOOKED_AT_PLACE = 1;
const MOVED = 1;
const PUT_AND_JUDGED = MOVED + LOOKED_AT_PLACE + CALLS_OF_A_LOCAL_ROUND + LOOKED_AT_PLACE;
const PUT_ONE_ON_ANOTHER = LOOKED_AT_PLACE + (BATCH.length - 1) * PUT_AND_JUDGED;
const JUDGED_FOR_ALL =
  CALLS_OF_A_REMOTE_PASS_FOR_A_BATCH +
  CALLS_THAT_SEE_WHAT_A_BATCH_LACKS +
  CALLS_OF_AN_UNHELD_ROUND_FOR_A_BATCH +
  CALLS_THAT_SEE_WHAT_A_BATCH_LACKS;
const LAST_OFFERED = 1;
const TRUNK_MOVED = 1;
const LOOKED_FOR_IN_TRUNK = BATCH.length - 1;
const RECORD_OPENED = 1;
const MERGED = 1;
const NOTICE_SENT = 1;
const TRUNK_READ = 1;
const ENTERED =
  LAST_OFFERED +
  TRUNK_MOVED +
  LOOKED_FOR_IN_TRUNK +
  BATCH.length * (RECORD_OPENED + MERGED + NOTICE_SENT + TRUNK_READ);
const CALLS_OF_A_WHOLE_BATCH = PUT_ONE_ON_ANOTHER + JUDGED_FOR_ALL + ENTERED;

async function leaveThreeInLine() {
  const shop = await openShopBehindOne(nameStreams(2), 1);
  return { ...shop, startWithThree: (ids: string) => shop.startBoros(ids, BATCH.length) };
}

async function letThreeEnter(): Promise<ShopBehindOne> {
  const shop = await leaveThreeInLine();
  await shop.goOn(shop.startWithThree("lived"));
  return shop;
}

async function expectSameEntryAsWhenLived(
  { app, watched }: ShopBehindOne,
  lived: ShopBehindOne,
): Promise<void> {
  expect(watched.moves).toEqual([{ entered: BATCH, passed: EVERY_CHECK }]);
  const entries = await readEntriesInLog(app);
  expect(entries.map(({ stream, enteredWith }) => [stream, enteredWith])).toEqual(
    BATCH.map((stream) => [stream, BATCH.filter((other) => other !== stream)]),
  );
  for (const { holds } of watched.rounds.slice(-1)) expect(holds).toEqual(BATCH);
  expect(await readKindsOfEach(app, BATCH)).toEqual(await readKindsOfEach(lived.app, BATCH));
  expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
}

describe("the process dying at any call while three streams enter together as the policy says", () => {
  const livedThroughAll = letThreeEnter();

  it("dies at every call that the work makes: none is left out", async () => {
    const shop = await leaveThreeInLine();
    expect(await callsIn(shop.startWithThree("counted"), shop.goOn)).toBe(CALLS_OF_A_WHOLE_BATCH);
    await expectSameEntryAsWhenLived(shop, await livedThroughAll);
  });

  it.each(everyDeath(CALLS_OF_A_WHOLE_BATCH))(
    "at call $atCall, $moment it took effect: the next boros has them enter as one that lived",
    async (death) => {
      const shop = await leaveThreeInLine();
      const dying = mortal(shop.startWithThree("dying"), death);
      await Promise.race([shop.goOn(dying.app), dying.died]);
      await dying.atRest();
      await shop.goOn(shop.startWithThree("next"));
      await expectSameEntryAsWhenLived(shop, await livedThroughAll);
    },
  );
});
