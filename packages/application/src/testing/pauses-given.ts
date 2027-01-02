import type { StreamId } from "@boros/kernel";
import { expect } from "vitest";
import { giveOrderToHoldBack, liftOrderToHoldBack } from "../orders/give-order.ts";
import type { ScopeOfOrder } from "../orders/order-to-hold-back.ts";
import { type AnswerToPause, giveOrderToPause } from "../pauses/pause-work.ts";
import type { PendingEffect, WorkStore } from "../ports.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { handClock } from "./clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import { PAUSE } from "./orders-to-hold-back.ts";
import { historyOf } from "./requests.ts";
import { withBlogBesideShop } from "./stopped-queues.ts";

const SHORT_DISK = { kind: "short", freeBytes: 0 } as const;

export async function pauseOn(app: TestApplication, scope: ScopeOfOrder): Promise<void> {
  expect((await giveOrderToHoldBack(app, scope, PAUSE)).kind).toBe("given");
}

export async function pauseAndEndWorkOn(app: TestApplication, scope: ScopeOfOrder): Promise<AnswerToPause> {
  const answer = await giveOrderToPause(app, scope);
  expect(answer).toMatchObject({ kind: "given", notEnded: [] });
  return answer;
}

export async function liftPauseOn(app: TestApplication, scope: ScopeOfOrder): Promise<void> {
  expect(await liftOrderToHoldBack(app, scope)).toMatchObject({ kind: "lifted", order: { kind: "pause" } });
}

const ROLLED_BACK = new Error("Only read.");

async function countFailuresOf(store: WorkStore, { id }: PendingEffect): Promise<number> {
  let counted = 0;
  const reading = store.transaction(async (tx) => {
    counted = await tx.countEffectFailure(id);
    throw ROLLED_BACK;
  });
  await expect(reading).rejects.toBe(ROLLED_BACK);
  return counted - 1;
}

export async function readWhatPauseKeeps(app: TestApplication) {
  const { store } = app;
  const streams = await store.transaction((tx) => tx.streams());
  const histories = new Map<StreamId, Awaited<ReturnType<typeof historyOf>>>();
  for (const id of streams) histories.set(id, await historyOf(app, id));
  const pending = await store.transaction((tx) => tx.pendingEffects());
  const failures: number[] = [];
  for (const each of pending) failures.push(await countFailuresOf(store, each));
  return { histories, pending, failures };
}

export class StoreAskedBeforeTransaction implements WorkStore {
  transactions = 0;
  private readonly store: WorkStore;
  private readonly atTransaction: number;
  private readonly ask: () => Promise<unknown>;

  constructor(store: WorkStore, atTransaction: number, ask: () => Promise<unknown>) {
    this.store = store;
    this.atTransaction = atTransaction;
    this.ask = ask;
  }

  transaction: WorkStore["transaction"] = async (work) => {
    this.transactions += 1;
    if (this.transactions === this.atTransaction) await this.ask();
    return this.store.transaction(work);
  };

  close: WorkStore["close"] = () => this.store.close();
}

export function shopBesideBlogWithHandClock(policy = TEST_POLICY) {
  const clock = handClock();
  return { app: withBlogBesideShop(testApplication({ clock, policy })), clock };
}

export async function expectNothingGoesOn(app: TestApplication): Promise<void> {
  const kept = await readWhatPauseKeeps(app);
  const asked = app.world.requests.length;
  await runUntilIdle(app);
  expect(await readWhatPauseKeeps(app)).toEqual(kept);
  expect(app.world.requests).toHaveLength(asked);
  expect(await nextWake(app)).toBeUndefined();
  expect(await nextWake(app, undefined, SHORT_DISK)).toBeUndefined();
}
