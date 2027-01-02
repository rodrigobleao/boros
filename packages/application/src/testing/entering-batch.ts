import type { CommitId, StreamId } from "@boros/kernel";
import { expect } from "vitest";
import { START_OF_LOG } from "../log/cursor.ts";
import { runUntilIdle } from "../service/run.ts";
import { readKnown } from "./batches-kept.ts";
import { TEST_PROJECT, type TestApplication } from "./fakes.ts";
import { type JudgedShop, letBatchBeJudged } from "./judged-batch.ts";
import { tell } from "./requests.ts";

const MORE_EVENTS_THAN_ANY_TEST_RECORDS = 10_000;

export type EnteringShop = JudgedShop & {
  readonly heads: Map<StreamId, CommitId>;
  readonly trunkWentTo: CommitId[];
  beforeTrunkMoves: () => Promise<unknown>;
};

export async function letBatchEnter(...asked: Parameters<typeof letBatchBeJudged>): Promise<EnteringShop> {
  const shop = await letBatchBeJudged(...asked);
  shop.letTrunkMove();
  const { world } = shop.app;
  const { moveTrunkToLastOfBatch } = world;
  const entering: EnteringShop = {
    ...shop,
    heads: new Map(),
    trunkWentTo: [],
    beforeTrunkMoves: async () => undefined,
  };
  world.moveTrunkToLastOfBatch = async (...order) => {
    await entering.beforeTrunkMoves();
    const standing = (await readKnown(shop.app))?.batch.standing ?? [];
    for (const { stream, head } of standing) entering.heads.set(stream, head);
    const trunk = world.trunk;
    const outcome = await moveTrunkToLastOfBatch(...order);
    if (world.trunk !== trunk) entering.trunkWentTo.push(world.trunk);
    return outcome;
  };
  return entering;
}

export async function readEntriesInLog({ store }: TestApplication) {
  const { organization, id: project } = TEST_PROJECT;
  const placed = await store.transaction((tx) =>
    tx.eventsAfter({ organization, project }, START_OF_LOG, MORE_EVENTS_THAN_ANY_TEST_RECORDS),
  );
  return placed.flatMap(({ event: { body, meta } }) => {
    if (body.type !== "StreamMerged") return [];
    const { type: _type, ...entry } = body;
    return [{ stream: meta.stream, ...entry }];
  });
}

export function describeEntry(
  { heads }: EnteringShop,
  stream: StreamId,
  batch: readonly StreamId[],
): Record<string, unknown> {
  const last = batch.at(-1);
  return {
    stream,
    commit: heads.get(stream),
    enteredWith: batch.filter((each) => each !== stream),
    ...(stream === last ? {} : { trunkMovedTo: last && heads.get(last) }),
  };
}

export async function isBatchPassed(app: TestApplication): Promise<boolean> {
  return (await readKnown(app))?.batch.stage === "passed";
}

export async function workAndActOnceAfterTransaction(
  { app, letPauseEnd }: EnteringShop,
  isMoment: () => Promise<boolean>,
  act: () => Promise<unknown>,
): Promise<{ readonly hasActed: boolean }> {
  const { store } = app;
  let hasActed = false;
  const transact: TestApplication["store"]["transaction"] = async (work) => {
    const answer = await store.transaction(work);
    if (!hasActed && (await isMoment())) {
      hasActed = true;
      await act();
    }
    return answer;
  };
  letPauseEnd();
  await runUntilIdle({ ...app, store: { transaction: transact, close: () => store.close() } });
  return { hasActed };
}

export function isTransactionOfPassedBatch(app: TestApplication, transaction: number) {
  let seen = 0;
  return async (): Promise<boolean> => {
    seen += (await isBatchPassed(app)) ? 1 : 0;
    return seen === transaction;
  };
}

export async function listStreamsThatBegan({ store }: TestApplication): Promise<StreamId[]> {
  const pending = await store.transaction((tx) => tx.pendingEffects());
  return pending.filter(({ retryAt }) => retryAt !== undefined).map(({ stream }) => stream);
}

export const cancel = (app: TestApplication, stream: StreamId) => tell(app, stream, { type: "CancelStream" });

export async function expectToHaveEnteredTogether(
  shop: EnteringShop,
  batch: readonly StreamId[],
): Promise<void> {
  const { app, trunkWentTo, heads } = shop;
  expect(await readEntriesInLog(app)).toEqual(batch.map((stream) => describeEntry(shop, stream, batch)));
  expect(trunkWentTo).toEqual(batch.slice(-1).map((last) => heads.get(last)));
  expect(app.world.trunk).toBe(trunkWentTo.at(-1));
  for (const stream of batch) expect(app.world.memory.trunkFile(`src/${stream}.ts`)).toBeDefined();
}
