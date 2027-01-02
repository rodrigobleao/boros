import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { hasAgentBegun } from "../../agent/start-of-agent.ts";
import { workOf } from "../../agent/work.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { kindsInLogOf } from "../../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import {
  liftPauseOn,
  pauseOn,
  readWhatPauseKeeps,
  StoreAskedBeforeTransaction,
} from "../../testing/pauses-given.ts";
import { FakeRecords } from "../../testing/records.ts";
import { historyOf, open, stream } from "../../testing/requests.ts";

const project = ProjectConfigSchema.parse({
  ...PROJECT_CHECKED_ONCE_WHOLE,
  setup: [{ name: "install", command: ["pnpm", "install"] }],
  gates: [
    { name: "tests", command: ["run-the-tests"] },
    { name: "scan", command: ["scan"], unheld: true },
  ],
  pullRequests: { repository: "acme/shop" },
});
const routes = { ...TEST_POLICY.routes, review: { runtime: "other-family" } };
const policy = PolicySchema.parse({ ...TEST_POLICY, routes });

const KINDS_OF_WHOLE_LIFE = [
  ...["StreamOpened", "PlanningStarted", "StreamPlanned", "RunStarted", "RunSucceeded", "GatesPassed"],
  ...["StepSealed", "ChecksAwaited", "GatesPassed", "ChangeAssessed", "ReviewPassed"],
  ...["EntryGatesAwaited", "GatesPassed", "ChangeRecorded", "StreamMerged", "TrunkPassed"],
];
const KINDS_TOLD_BY_SHORT_ORDERS = [
  "StepSealed",
  "ChecksAwaited",
  "ChangeAssessed",
  "EntryGatesAwaited",
  "ChangeRecorded",
  "StreamMerged",
];

function shopWithOneRequest() {
  const checks = new ChecksWithTrunkReadApart();
  const app = testApplication({ project, policy, checks, records: new FakeRecords() });
  app.world.onChange = () => ({ paths: ["package.json"], lines: 12 });
  const countWorkAsked = () => ({
    sessions: app.world.requests.length,
    rounds: app.world.rounds.length,
    judged: checks.judged.length,
    trunksRead: checks.trunksRead.length,
  });
  return { app, countWorkAsked };
}

async function workAsking(app: TestApplication, transaction: number, ask: () => Promise<unknown>) {
  const store = new StoreAskedBeforeTransaction(app.store, transaction, ask);
  await runUntilIdle({ ...app, store });
  return store.transactions;
}

async function countTransactionsOfWholeLife(): Promise<number> {
  const { app } = shopWithOneRequest();
  await open(app, stream);
  const transactions = await workAsking(app, 0, async () => {});
  expect(await kindsInLogOf(app, stream)).toEqual(KINDS_OF_WHOLE_LIFE);
  return transactions;
}

const TRANSACTIONS_OF_WHOLE_LIFE = await countTransactionsOfWholeLife();
const EVERY_MOMENT = Array.from({ length: TRANSACTIONS_OF_WHOLE_LIFE }, (_, index) => index + 1);

async function listAgentsFalselySaidToBegin(app: TestApplication): Promise<string[]> {
  return app.store.transaction(async (tx) => {
    const neverAsked: string[] = [];
    for (const pending of await tx.pendingEffects()) {
      const asksForSession = workOf(pending).some(({ kind }) => kind === "run");
      const wasAsked = app.world.requests.some(({ run }) => run.id === pending.id);
      if (asksForSession && !wasAsked && (await hasAgentBegun(tx, pending))) neverAsked.push(pending.id);
    }
    return neverAsked;
  });
}

async function expectWholeLifeAskedOnce({ app, countWorkAsked }: ReturnType<typeof shopWithOneRequest>) {
  await runUntilIdle(app);
  expect(await kindsInLogOf(app, stream)).toEqual(KINDS_OF_WHOLE_LIFE);
  expect((await readWhatPauseKeeps(app)).pending).toEqual([]);
  const { sessions } = countWorkAsked();
  expect(sessions).toBe(3);
  expect(app.world.notices).toHaveLength(1);
}

describe("a pause given before any transaction of the whole life of a stream", () => {
  it.each(EVERY_MOMENT)(
    "lets no session, round or question at the remote begin, records no answer of one, and costs nothing once lifted: transaction %i",
    async (moment) => {
      const shop = shopWithOneRequest();
      const { app, countWorkAsked } = shop;
      await open(app, stream);
      let [asked, recorded] = [countWorkAsked(), 0];
      await workAsking(app, moment, async () => {
        await pauseOn(app, ON_SHOP);
        asked = countWorkAsked();
        recorded = (await historyOf(app, stream)).length;
      });
      const kinds = await kindsInLogOf(app, stream);
      expect(recorded).toBeGreaterThan(0);
      expect(countWorkAsked()).toEqual(asked);
      expect(KINDS_TOLD_BY_SHORT_ORDERS).toEqual(expect.arrayContaining(kinds.slice(recorded)));

      expect(await listAgentsFalselySaidToBegin(app)).toEqual([]);

      const kept = await readWhatPauseKeeps(app);
      expect(kept.failures.every((failures) => failures === 0)).toBe(true);
      expect(kept.pending.every(({ retryAt }) => retryAt === undefined || retryAt === 0)).toBe(true);
      expect(await nextWake(app)).toBeUndefined();
      await liftPauseOn(app, ON_SHOP);
      expect(await readWhatPauseKeeps(app)).toEqual(kept);
      await expectWholeLifeAskedOnce(shop);
    },
  );

  it.each(EVERY_MOMENT)(
    "costs nothing either when it is lifted before the work looks again: transaction %i",
    async (moment) => {
      const shop = shopWithOneRequest();
      await open(shop.app, stream);
      await workAsking(shop.app, moment, async () => {
        await pauseOn(shop.app, ON_SHOP);
        await liftPauseOn(shop.app, ON_SHOP);
      });
      await expectWholeLifeAskedOnce(shop);
    },
  );
});
