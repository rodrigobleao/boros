import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readKnown } from "../../testing/batches-kept.ts";
import {
  CALLS_OF_A_REMOTE_PASS_FOR_A_BATCH,
  CALLS_OF_A_REMOTE_REFUSAL_FOR_A_BATCH,
  CALLS_OF_AN_UNHELD_ROUND_FOR_A_BATCH,
  CALLS_THAT_SEE_WHAT_A_BATCH_LACKS,
} from "../../testing/calls.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { entriesInOrder, first, REFUSED_FOR_CERTAIN, second } from "../../testing/entry-line.ts";
import { type JudgedShop, letBatchBeJudged, readKindsOfEach } from "../../testing/judged-batch.ts";
import { keepTrunkFromBeingRead, readStanding } from "../../testing/put-in-batch.ts";

const PAIR: readonly StreamId[] = [first, second];
const PASSED = { kind: "passed" } as const;
const UP_TO_THE_UNHELD_ROUND =
  CALLS_OF_A_REMOTE_PASS_FOR_A_BATCH +
  CALLS_THAT_SEE_WHAT_A_BATCH_LACKS +
  CALLS_OF_AN_UNHELD_ROUND_FOR_A_BATCH;

async function closeBatch(answers: Parameters<typeof letBatchBeJudged>[2] = {}): Promise<JudgedShop> {
  const shop = await letBatchBeJudged(PAIR, {}, answers);
  const readTrunkAgain = keepTrunkFromBeingRead(shop.app);
  await shop.goOn();
  readTrunkAgain();
  expect(await readStanding(shop.app)).toMatchObject({ stage: "closed", standing: PAIR });
  const { integrate } = shop.app.world;
  shop.app.world.integrate = async (...order) => {
    if (order[1] === first) throw new Error("The remote did not answer.");
    return integrate.apply(shop.app.world, order);
  };
  return shop;
}

async function readWhatIsLeft({ app }: JudgedShop) {
  const known = await readKnown(app);
  return {
    known: { nextMayHave: known?.nextMayHave, alone: known?.alone, standing: await readStanding(app) },
    kinds: await readKindsOfEach(app, PAIR),
    entered: entriesInOrder(app),
    trunk: app.world.trunk,
  };
}

const RECORD_OPENED = 1;
const TRUNK_ORDERED = 1;
const FILES_OF_FIRST_COMPARED = 1;
const FIRST_GOES_ON_ALONE = FILES_OF_FIRST_COMPARED + RECORD_OPENED + TRUNK_ORDERED;

function everyDeathButAfterFailedOrder(calls: number) {
  return everyDeath(calls).slice(0, -1);
}

const RECORD_OF_EACH_OPENED = PAIR.length * RECORD_OPENED;
const LAST_OFFERED = 1;
const CALLS_OF_A_PASS =
  UP_TO_THE_UNHELD_ROUND +
  CALLS_THAT_SEE_WHAT_A_BATCH_LACKS +
  RECORD_OF_EACH_OPENED +
  LAST_OFFERED +
  TRUNK_ORDERED;
const CALLS_REFUSED_BY_THE_REMOTE = CALLS_OF_A_REMOTE_REFUSAL_FOR_A_BATCH + FIRST_GOES_ON_ALONE;
const CALLS_REFUSED_BY_UNHELD_GATES = UP_TO_THE_UNHELD_ROUND + FIRST_GOES_ON_ALONE;

const LIVES = [
  {
    what: "both rounds pass",
    answers: {},
    calls: CALLS_OF_A_PASS,
    deaths: everyDeathButAfterFailedOrder(CALLS_OF_A_PASS),
    left: { stage: "entering", standing: PAIR },
    alone: [],
  },
  {
    what: "the remote refuses",
    answers: {
      remote: (holds: readonly StreamId[]) => (holds.length === 2 ? REFUSED_FOR_CERTAIN : PASSED),
    },
    calls: CALLS_REFUSED_BY_THE_REMOTE,
    deaths: everyDeathButAfterFailedOrder(CALLS_REFUSED_BY_THE_REMOTE),
    left: { stage: "closed", standing: [first] },
    alone: PAIR,
  },
  {
    what: "the unheld gates refuse",
    answers: {
      unheld: (holds: readonly StreamId[]) =>
        holds.length === 2 ? ({ kind: "refused", printed: "nothing held it" } as const) : PASSED,
    },
    calls: CALLS_REFUSED_BY_UNHELD_GATES,
    deaths: everyDeathButAfterFailedOrder(CALLS_REFUSED_BY_UNHELD_GATES),
    left: { stage: "closed", standing: [first] },
    alone: PAIR,
  },
];

describe.each(LIVES)(
  "the process dying at any call while the last is judged for all and $what",
  ({ answers, calls, deaths, left, alone }) => {
    it("dies at every call that the work makes: none is left out", async () => {
      const shop = await closeBatch(answers);
      expect(await callsIn(shop.startBoros("first"), shop.goOn)).toBe(calls);
      expect(await readStanding(shop.app)).toMatchObject(left);
      expect((await readKnown(shop.app))?.alone).toEqual(alone);
    });

    it.each(deaths)(
      "at call $atCall, $moment it took effect: a new process ends as one that lived",
      async (death) => {
        const lived = await closeBatch(answers);
        await lived.goOn();
        const shop = await closeBatch(answers);
        const dying = mortal(shop.startBoros("first"), death);
        await Promise.race([shop.goOn(dying.app), dying.died]);
        await dying.atRest();
        await shop.goOn(shop.startBoros("second"));
        expect(await readWhatIsLeft(shop)).toEqual(await readWhatIsLeft(lived));
        const askedOfRemote = new Set(shop.checks.judged.slice(shop.judgedBefore));
        expect(askedOfRemote.size).toBe(1);
      },
    );
  },
);
