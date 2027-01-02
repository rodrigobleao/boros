import { type EffectId, MS_PER_SECOND, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TRUNK_LOOK_INTERVAL_MS } from "../../gates/wait-for-trunk.ts";
import { dispatch } from "../../service/dispatch.ts";
import { keepByHand, readKnown } from "../../testing/batches-kept.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { entriesInOrder, first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import {
  keepTrunkFromBeingRead,
  leaveStreamsInLine,
  letStreamsEnterTogether,
  readStanding,
} from "../../testing/put-in-batch.ts";
import {
  askForWork,
  books,
  breakTrunk,
  maps,
  mending,
  openShop,
  policyWith,
  shopWhoseTrunkBreaks,
  workAfter,
} from "../../testing/red-trunk.ts";
import { historyOf, statusOf, tell } from "../../testing/requests.ts";
import { goOnInEntryBatch, takeTurnInEntryBatch } from "../put-in-entry-batch.ts";

async function findWorkOf(app: TestApplication, stream: StreamId) {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const found = pending.find((each) => each.stream === stream);
  if (!found) throw new Error(`Nothing waits for the stream ${stream}.`);
  return found;
}

async function carryOutWorkOf(
  app: TestApplication,
  stream: StreamId,
  isDone: () => Promise<boolean>,
): Promise<void> {
  for (let turn = 0; turn < 10 && !(await isDone()); turn += 1)
    await dispatch(app, await findWorkOf(app, stream));
  expect(await isDone()).toBe(true);
}

async function listBegun(app: TestApplication): Promise<EffectId[]> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.filter(({ retryAt }) => retryAt !== undefined).map(({ id }) => id);
}

function cancelAtOrder(
  { app, putOn }: Awaited<ReturnType<typeof letStreamsEnterTogether>>,
  stream: StreamId,
  order: number,
): void {
  const { putOwnCommitsOnTopOf } = app.world;
  app.world.putOwnCommitsOnTopOf = async (...given) => {
    const outcome = await putOwnCommitsOnTopOf(...given);
    const orders = putOn.filter(([each]) => each === stream).length;
    if (given[1] === stream && orders === order) await tell(app, stream, { type: "CancelStream" });
    return outcome;
  };
}

async function letMapsWaitForRedTrunk({ isBatchKept }: { readonly isBatchKept: boolean }) {
  const policy = policyWith({ maxConcurrentStreams: 4, maxAttemptsPerStep: 1, replan: { times: 0 } });
  const shop = openShop(shopWhoseTrunkBreaks({ policy }));
  const { app, world } = shop;
  const failToIntegrate = () => {
    throw new Error("The trunk does not answer.");
  };
  world.onIntegrate = failToIntegrate;
  if (isBatchKept) await keepByHand(app, {});
  await askForWork(app, maps);
  breakTrunk(world);
  await askForWork(app, books);
  world.onIntegrate = () => undefined;
  await workAfter(shop, policy.effectTries.firstPauseSeconds * MS_PER_SECOND);
  await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
  expect(await statusOf(app, maps)).toMatchObject({ status: "reverifying", awaits: "checks" });
  world.onIntegrate = failToIntegrate;
  await askForWork(app, mending);
  await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
  expect((await statusOf(app, mending)).status).toBe("integrating");
  expect(await statusOf(app, maps)).toMatchObject({ status: "reverifying", awaits: "checks" });
  world.onIntegrate = () => undefined;
  await workAfter(shop, 10 * TRUNK_LOOK_INTERVAL_MS);
  await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
  expect(entriesInOrder(app).slice(0, 2)).toEqual([mending, maps]);
  const logOfMaps = (await historyOf(app, maps)).map(({ body }) => body);
  return { app, logOfMaps };
}

describe("the turn of a stream in a batch", () => {
  it("is not taken by one that another came before since the work looked, nor marks it as begun", async () => {
    const { app, putOn, putWhole } = await letStreamsEnterTogether();
    const begun = await listBegun(app);
    await dispatch(app, await findWorkOf(app, third));
    expect({ putOn, putWhole }).toEqual({ putOn: [], putWhole: [] });
    expect(await listBegun(app)).toEqual(begun);
  });

  it("is of the first alone once the batch passed, and all have begun to enter", async () => {
    const shop = await letStreamsEnterTogether();
    const { app, checks, putOn, putWhole } = shop;
    await shop.goOn();
    const [orders, judged] = [putOn.length, checks.judged.length];
    const begun = await listBegun(app);
    expect(begun).toHaveLength(3);
    for (const stream of [second, third]) await dispatch(app, await findWorkOf(app, stream));
    expect(putOn).toHaveLength(orders);
    expect(checks.judged).toHaveLength(judged);
    expect(putWhole).toEqual([]);
    expect(await listBegun(app)).toEqual(begun);
  });

  it("goes to the next, on the same last one, when the one being put is cancelled", async () => {
    const shop = await letStreamsEnterTogether();
    const { app, putOn } = shop;
    cancelAtOrder(shop, second, 3);
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    await shop.goOn();
    expect(await readStanding(app)).toEqual({
      stage: "closed",
      standing: [first, third],
      left: [],
      putOnAnother: [third],
    });
    expect(putOn.filter(([stream]) => stream === first)).toEqual([[first, "trunk"]]);
  });

  it("closes the batch when the others are gone, before the one left goes on as today", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app, checks } = shop;
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    cancelAtOrder(shop, second, 3);
    const kept: ReturnType<typeof readStanding>[] = [];
    checks.onChecks = () => {
      kept.push(readStanding(app));
      return { kind: "passed" };
    };
    await shop.goOn();
    expect(await Promise.all(kept)).toMatchObject([{ stage: "closed", standing: [first] }]);
    expect(entriesInOrder(app)).toEqual([first]);
  });

  it("finds nobody where one stood that was stopped, though nobody took a turn since", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app } = shop;
    const { putOwnCommitsOnTopOf } = app.world;
    app.world.putOwnCommitsOnTopOf = async (...given) => {
      if (given[1] === second) throw new Error("The folder is in use.");
      return putOwnCommitsOnTopOf(...given);
    };
    await shop.goOn();
    expect((await readStanding(app)).standing).toEqual([first]);
    const { id } = await findWorkOf(app, second);
    await app.store.transaction((tx) => tx.postponeEffect(id));
    for (const stream of [first, second]) await tell(app, stream, { type: "CancelStream" });
    await shop.goOn();
    expect((await statusOf(app, first)).status).toBe("parked");
    expect((await readStanding(app)).standing).toEqual([]);
  });

  it("is over for the batch at the notice of one that stood among others and was stopped", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app } = shop;
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    expect((await readStanding(app)).standing).toEqual([first, second]);
    await tell(app, first, { type: "CancelStream" });
    await dispatch(app, await findWorkOf(app, first));
    expect((await readStanding(app)).standing).toEqual([]);
  });

  it("ends with no answer and nobody standing when the line is empty by then", async () => {
    const { app } = await letStreamsEnterTogether({ streams: [first, second] });
    const pending = await findWorkOf(app, first);
    const turn = await app.store.transaction((tx) => takeTurnInEntryBatch(tx, pending, app.clock));
    if (turn === undefined) throw new Error("It is not the turn of the first.");
    expect(turn).toMatchObject({ kind: "is_put", place: { kind: "trunk" } });
    await app.store.transaction((tx) => tx.postponeEffect(pending.id));
    for (const stream of [first, second])
      expect((await tell(app, stream, { type: "CancelStream" })).kind).toBe("accepted");
    const goOnAsToday = () => Promise.reject(new Error("It went on alone."));
    const end = await goOnInEntryBatch(app, PROJECT_CHECKED_ONCE_WHOLE, { pending, turn }, goOnAsToday);
    expect(end).toEqual({ type: "WaitForTrunk", next: { kind: "turn_ended" } });
    expect((await readStanding(app)).standing).toEqual([]);
  });

  it("ends in the trunk for one whose work the trunk holds already, and the next begins there", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app } = shop;
    const { memory } = app.world;
    memory.repository.trunk = memory.headOf(first);
    await shop.goOn();
    expect((await statusOf(app, first)).status).toBe("merged");
    expect(await kindsInLogOf(app, first)).not.toContain("StreamRebased");
    expect(entriesInOrder(app)).toEqual([second]);
  });

  it("is not needed by one that waits outside the line for a trunk that is refused by itself", async () => {
    const { app, logOfMaps } = await letMapsWaitForRedTrunk({ isBatchKept: true });
    expect(await readKnown(app)).toBeDefined();
    const today = await letMapsWaitForRedTrunk({ isBatchKept: false });
    expect(await readKnown(today.app)).toBeUndefined();
    expect(logOfMaps).toEqual(today.logOfMaps);
  });
});

describe("what is kept of a batch, before anyone takes the next turn", () => {
  it("has it closed as soon as the last of the line stands, so nobody who joins the line then follows it", async () => {
    const { app } = await letStreamsEnterTogether({ streams: [first, second] });
    await carryOutWorkOf(app, first, async () => (await readStanding(app)).standing.includes(first));
    expect((await readStanding(app)).stage).toBe("gathering");
    await carryOutWorkOf(app, second, async () => (await readStanding(app)).standing.includes(second));
    expect(await readStanding(app)).toMatchObject({ stage: "closed", standing: [first, second] });
  });

  it("has nobody standing as soon as the last of it entered, and lets one more into the next", async () => {
    const { app } = await leaveStreamsInLine({ streams: [first, second] });
    await keepByHand(app, { nextMayHave: 1 });
    await carryOutWorkOf(app, first, async () => (await statusOf(app, first)).status === "merged");
    expect(await readKnown(app)).toMatchObject({
      nextMayHave: 2,
      batch: { stage: "gathering", standing: [] },
    });
  });
});
