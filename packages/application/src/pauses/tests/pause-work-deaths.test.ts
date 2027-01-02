import { describe, expect, it } from "vitest";
import { giveOrderToHoldBack } from "../../orders/give-order.ts";
import { workUntilTold } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { waitForEver } from "../../testing/closing-boros.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { kindsOfWorkInLogOf } from "../../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { ON_SHOP, PAUSE } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, readWhatPauseKeeps } from "../../testing/pauses-given.ts";
import { oneStep, plan, stream, until } from "../../testing/requests.ts";
import { readingLeftUnderWay, runLeftUnderWay } from "../../testing/work-under-pause.ts";
import { giveOrderToPause } from "../pause-work.ts";

const WORK_ENDED = 2;
const KINDS_OF_ONE_THAT_ENTERED =
  "StreamPlanned RunStarted RunSucceeded GatesPassed StepSealed ChangeAssessed StreamMerged".split(" ");

async function shopWithTwoSessionsLeft() {
  const app = testApplication({});
  await runLeftUnderWay(app);
  readingLeftUnderWay(app);
  return app;
}

const startBoros = (app: TestApplication) => workUntilTold(app, { before: () => {}, wait: () => false });

async function expectWorkGoesOnLater(app: TestApplication): Promise<void> {
  const kept = await readWhatPauseKeeps(app);
  await startBoros(app);
  expect(await app.world.list()).toEqual([]);
  expect(app.world.requests).toEqual([]);
  expect(await readWhatPauseKeeps(app)).toEqual(kept);
  await liftPauseOn(app, ON_SHOP);
  await startBoros(app);
  expect(await kindsOfWorkInLogOf(app, stream)).toEqual(KINDS_OF_ONE_THAT_ENTERED);
  expect(app.world.requests.map(({ attempt }) => attempt)).toEqual([1]);
}

describe("the process that gives a pause dying at any call", () => {
  it("makes one call for each piece of work that it ends", async () => {
    const app = await shopWithTwoSessionsLeft();
    expect(await callsIn(app, (counted) => giveOrderToPause(counted, ON_SHOP))).toBe(WORK_ENDED);
  });

  it.each(everyDeath(WORK_ENDED))(
    "at call $atCall, $moment it took effect: the order stands, and the next boros ends what is left",
    async (death) => {
      const app = await shopWithTwoSessionsLeft();
      const dying = mortal(app, death);
      void giveOrderToPause(dying.app, ON_SHOP);
      await dying.died;
      await dying.atRest();
      await expectWorkGoesOnLater(app);
    },
  );

  it("is given again by hand when it died, and ends what is left with no boros at work", async () => {
    const app = await shopWithTwoSessionsLeft();
    const dying = mortal(app, { atCall: 1, moment: "after" });
    void giveOrderToPause(dying.app, ON_SHOP);
    await dying.died;
    expect(await giveOrderToPause(app, ON_SHOP)).toMatchObject({ kind: "stood_already", ended: 1 });
    expect(await app.world.list()).toEqual([]);
  });
});

const PROCESSES_LEFT_ENDED = 1;
const CALLS_OF_A_START_UNDER_PAUSE = PROCESSES_LEFT_ENDED + WORK_ENDED;

describe("a boros that starts under a pause dying at any call", () => {
  const startsUnderPause = async () => {
    const app = await shopWithTwoSessionsLeft();
    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    return app;
  };

  it("ends the work before anything else, and carries out nothing", async () => {
    expect(await callsIn(await startsUnderPause(), startBoros)).toBe(CALLS_OF_A_START_UNDER_PAUSE);
  });

  it.each(everyDeath(CALLS_OF_A_START_UNDER_PAUSE))(
    "at call $atCall, $moment it took effect: the next one ends what is left",
    async (death) => {
      const app = await startsUnderPause();
      const dying = mortal(app, death);
      void startBoros(dying.app);
      await dying.died;
      await dying.atRest();
      await expectWorkGoesOnLater(app);
    },
  );
});

async function shopEndedByPause() {
  const app = testApplication({});
  const found: (string | undefined)[] = [];
  app.world.onRun = ({ workspace: { path } }) => {
    found.push(app.world.memory.read(path, "half.txt"));
    app.world.memory.write(path, "half.txt", "half done");
    return found.length === 1 ? waitForEver() : DONE;
  };
  await plan(app, stream, oneStep);
  const working = runUntilIdle(app);
  await until(() => found.length === 1);
  await giveOrderToPause(app, ON_SHOP);
  await working;
  await liftPauseOn(app, ON_SHOP);
  return { app, found };
}

const CALLS_AFTER_THE_WAY_BACK = await callsIn((await shopEndedByPause()).app, runUntilIdle);

describe("a boros that goes on after a pause dying at any call", () => {
  it.each(everyDeath(CALLS_AFTER_THE_WAY_BACK))(
    "at call $atCall, $moment it took effect: the run goes on in its workspace as it was left, once, and enters",
    async (death) => {
      const { app, found } = await shopEndedByPause();
      const dying = mortal(app, death);
      void runUntilIdle(dying.app);
      await dying.died;
      await dying.atRest();
      await runUntilIdle(app);
      expect(await kindsOfWorkInLogOf(app, stream)).toEqual(KINDS_OF_ONE_THAT_ENTERED);
      expect(found).toEqual([undefined, "half done"]);
      const [first, again] = app.world.requests;
      expect(again).toMatchObject({ run: first?.run, attempt: 1 });
    },
  );
});
