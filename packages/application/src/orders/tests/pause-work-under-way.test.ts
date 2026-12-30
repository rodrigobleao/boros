import { type GateOutcome, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { dispatch } from "../../service/dispatch.ts";
import { runUntilIdle } from "../../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { DONE, type FakeEnding } from "../../testing/endings.ts";
import { ChecksAnsweredByHand, entriesInOrder, kindsInLogOf } from "../../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { drainOn, ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn, readWhatPauseKeeps } from "../../testing/pauses-given.ts";
import { oneStep, plan, statusOf, stream, tell, until } from "../../testing/requests.ts";
import {
  leaveRunAskedByDeadProcess,
  ofBlog,
  planInBlog,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";

const second = StreamIdSchema.parse("stream-2");
const KINDS_OF_ONE_THAT_ENTERED =
  "StreamPlanned RunStarted RunSucceeded GatesPassed StepSealed ChangeAssessed StreamMerged".split(" ");
const gone = () => new Error("It ended without saying how.");
const COULD_NOT_RUN: GateOutcome = { kind: "could_not_run", gate: "tests", detail: "Aborted" };

type UnderWay = {
  readonly app: TestApplication;
  readonly troubles: RecordedTroubles;
  readonly isUnderWay: () => boolean;
  readonly endWell: () => void;
  readonly fail: () => void;
};

function runUnderWay(failWith?: FakeEnding): UnderWay {
  const troubles = new RecordedTroubles();
  const app = testApplication({ troubles });
  const { promise, resolve, reject } = Promise.withResolvers<FakeEnding>();
  let runs = 0;
  app.world.onRun = () => (runs++ === 0 ? promise : DONE);
  if (failWith) app.world.remembers = false;
  return {
    app,
    troubles,
    isUnderWay: () => runs === 1,
    endWell: () => resolve(DONE),
    fail: () => (failWith ? resolve(failWith) : reject(gone())),
  };
}

function gatesUnderWay(failWith?: GateOutcome): UnderWay {
  const troubles = new RecordedTroubles();
  const app = testApplication({ troubles });
  const { promise, resolve, reject } = Promise.withResolvers<GateOutcome>();
  let rounds = 0;
  app.world.onGates = () => (rounds++ === 0 ? promise : { kind: "passed" });
  return {
    app,
    troubles,
    isUnderWay: () => rounds === 1,
    endWell: () => resolve({ kind: "passed" }),
    fail: () => (failWith ? resolve(failWith) : reject(gone())),
  };
}

function shortOrderUnderWay(order: "seal" | "changes" | "integrate"): UnderWay {
  const troubles = new RecordedTroubles();
  const app = testApplication({ troubles });
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const { world } = app;
  let orders = 0;
  const waitTheFirstTime = async () => {
    if (orders++ === 0) await promise;
  };
  const [seal, changes, integrate] = [
    world.seal.bind(world),
    world.changes.bind(world),
    world.integrate.bind(world),
  ];
  if (order === "seal") world.seal = (...asked) => waitTheFirstTime().then(() => seal(...asked));
  if (order === "changes") world.changes = (...asked) => waitTheFirstTime().then(() => changes(...asked));
  if (order === "integrate")
    world.integrate = (...asked) => waitTheFirstTime().then(() => integrate(...asked));
  return { app, troubles, isUnderWay: () => orders === 1, endWell: resolve, fail: () => reject(gone()) };
}

const WORK_WITH_AN_ANSWER = [
  { work: "a run", start: () => runUnderWay() },
  { work: "a round of gates", start: () => gatesUnderWay() },
];
const WORK_THAT_FAILS = [
  ...WORK_WITH_AN_ANSWER,
  { work: "a run that was stopped", start: () => runUnderWay({ kind: "failed", why: "Stopped." }) },
  { work: "a run with no runtime", start: () => runUnderWay({ kind: "postponed", why: "", unopened: true }) },
  { work: "a round that could not run", start: () => gatesUnderWay(COULD_NOT_RUN) },
  { work: "a seal", start: () => shortOrderUnderWay("seal") },
];

async function pauseWhileUnderWay({ app, isUnderWay }: UnderWay) {
  await plan(app, stream, oneStep);
  const working = runUntilIdle(app);
  await until(isUnderWay);
  await pauseOn(app, ON_SHOP);
  return { working, kept: await readWhatPauseKeeps(app) };
}

const listWrong = ({ told, ofRuntimes, ofQueues }: RecordedTroubles) =>
  [...told, ...ofRuntimes, ...ofQueues].filter(({ wrong }) => wrong.length > 0);

async function expectEnteredAsIfNeverPaused({ app, troubles }: UnderWay): Promise<void> {
  await runUntilIdle(app);
  expect(await kindsInLogOf(app, stream)).toEqual(KINDS_OF_ONE_THAT_ENTERED);
  expect(listWrong(troubles)).toEqual([]);
}

describe("work under way as a pause is given", () => {
  it.each(WORK_WITH_AN_ANSWER)(
    "$work that ends well is recorded once it is lifted, and done once",
    async ({ start }) => {
      const underWay = start();
      const { working, kept } = await pauseWhileUnderWay(underWay);
      underWay.endWell();
      await working;
      expect(await readWhatPauseKeeps(underWay.app)).toEqual(kept);

      await liftPauseOn(underWay.app, ON_SHOP);
      await expectEnteredAsIfNeverPaused(underWay);
      expect(underWay.app.world.requests).toHaveLength(1);
    },
  );

  it.each(WORK_THAT_FAILS)(
    "$work that fails is counted nowhere, and is asked again once it is lifted",
    async ({ start }) => {
      const underWay = start();
      const { working, kept } = await pauseWhileUnderWay(underWay);
      underWay.fail();
      await working;
      expect(await readWhatPauseKeeps(underWay.app)).toEqual(kept);
      expect(listWrong(underWay.troubles)).toEqual([]);

      await liftPauseOn(underWay.app, ON_SHOP);
      await expectEnteredAsIfNeverPaused(underWay);
    },
  );

  it.each(WORK_THAT_FAILS)(
    "$work that fails once the pause was lifted is counted nowhere, and is asked again at once",
    async ({ start }) => {
      const underWay = start();
      const { working } = await pauseWhileUnderWay(underWay);
      await liftPauseOn(underWay.app, ON_SHOP);
      underWay.fail();
      await working;
      await expectEnteredAsIfNeverPaused(underWay);
    },
  );

  it.each([
    { order: "seal", recorded: "StepSealed" },
    { order: "changes", recorded: "ChangeAssessed" },
    { order: "integrate", recorded: "StreamMerged" },
  ] as const)(
    "a short order to the repository is recorded as $recorded, and what follows it waits",
    async ({ order, recorded }) => {
      const underWay = shortOrderUnderWay(order);
      const { working } = await pauseWhileUnderWay(underWay);
      underWay.endWell();
      await working;
      expect((await kindsInLogOf(underWay.app, stream)).at(-1)).toBe(recorded);
      await liftPauseOn(underWay.app, ON_SHOP);
      await expectEnteredAsIfNeverPaused(underWay);
    },
  );

  it("a failure of work that was taken up after the pause was lifted counts as any other", async () => {
    const app = testApplication({});
    await pauseOn(app, ON_SHOP);
    await liftPauseOn(app, ON_SHOP);
    app.world.onRun = () => Promise.reject(gone());
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect((await readWhatPauseKeeps(app)).failures).toEqual([1]);
  });

  it("a drain that is given meanwhile takes nothing from its count", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    app.world.onRun = async () => {
      await drainOn(app, ON_SHOP);
      return Promise.reject(gone());
    };
    await runUntilIdle(app);
    expect((await readWhatPauseKeeps(app)).failures).toEqual([1]);
  });

  it("a pause of another project does not reach it", async () => {
    const app = withBlogBesideShop(testApplication({}));
    await planInBlog(app);
    app.world.onRun = async () => {
      await pauseOn(app, ON_SHOP);
      return Promise.reject(gone());
    };
    await runUntilIdle(app);
    expect((await readWhatPauseKeeps(app)).failures).toEqual([1]);
    expect((await statusOf(app, ofBlog)).status).toBe("running");
  });

  it("the checks at the remote may end, and their answer is taken once the pause is over, for the same commit", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks });
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await checks.untilAsked(1);
    await pauseOn(app, ON_INSTALLATION);
    const kept = await readWhatPauseKeeps(app);
    checks.passAllFromNowOn();
    await working;
    expect(await readWhatPauseKeeps(app)).toEqual(kept);
    expect((await statusOf(app, stream)).status).toBe("checking");

    await liftPauseOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(checks.judged).toEqual([checks.judged[0], checks.judged[0]]);
  });
});

describe("an effect that a pass was about to carry out", () => {
  it("is not carried out when the pause came after the pass read it, and is once the pause is over", async () => {
    const app = testApplication({});
    await leaveRunAskedByDeadProcess(app);
    const kept = await readWhatPauseKeeps(app);
    const [pending] = kept.pending;
    if (!pending) throw new Error("No run was asked.");
    await pauseOn(app, ON_SHOP);
    await dispatch(app, pending);
    expect(app.world.opened).toEqual([]);
    expect(await readWhatPauseKeeps(app)).toEqual(kept);

    await liftPauseOn(app, ON_SHOP);
    await dispatch(app, pending);
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
  });
});

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

describe("a stream that is cancelled under a pause", () => {
  it("ends with its last word and its notice when its run was under way, and is not taken up by the lift", async () => {
    const { app, isUnderWay } = runUnderWay();
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(isUnderWay);
    await pauseOn(app, ON_SHOP);
    await tell(app, stream, cancel);
    await working;
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect((await kindsInLogOf(app, stream)).at(-1)).toBe("StreamParked");
    expect(app.world.notices.map(({ stream: of }) => of)).toEqual([stream]);

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("parked");
  });

  it("ends when its run waited for the pause to be over, also while the queue is stopped, and starts no session", async () => {
    const app = testApplication({});
    await leaveRunAskedByDeadProcess(app);
    await plan(app, second, oneStep);
    await stopQueue(app);
    await pauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    for (const id of [stream, second]) await tell(app, id, cancel);
    await runUntilIdle(app);
    for (const id of [stream, second])
      expect(await statusOf(app, id)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(app.world.notices).toHaveLength(2);
    expect(app.world.requests).toEqual([]);
    expect(entriesInOrder(app)).toEqual([]);
  });
});
