import { EffectIdSchema, InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { askTrunk } from "../../gates/ask-trunk.ts";
import type { PendingEffect } from "../../ports.ts";
import { dispatch } from "../../service/dispatch.ts";
import { streamsOf } from "../../service/front.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { first, second, third } from "../../testing/entry-line.ts";
import { askForWork, books, breakTrunk, maps, openShop } from "../../testing/red-trunk.ts";
import {
  askThirdFirstAndSecond,
  commitSent,
  lastRoundAskedBy,
  readLine,
  recordLastRoundToldStuck,
  recordRoundSent,
  streamsWaiting,
} from "../../testing/rounds-asked.ts";
import { findJobsToldStuckNow } from "../jobs-told-stuck.ts";
import { ROUND_LOOK_INTERVAL_MS } from "../line-of-rounds.ts";
import { lookAgainAtLineOfRounds } from "../wait-for-turn.ts";

describe("the line of rounds that wait to be sent", () => {
  it("leaves out one that waits for its next try after a failure, and has it in its old place from the last look before that try", async () => {
    const { app, clock } = await askThirdFirstAndSecond();
    const { id } = await lastRoundAskedBy(app, third);
    const nextTry = InstantSchema.parse(clock.now() + MS_PER_MINUTE);
    await app.store.transaction((tx) => tx.postponeEffect(id, nextTry));
    expect(await streamsWaiting(app)).toEqual([first, second]);
    clock.advance(MS_PER_MINUTE - ROUND_LOOK_INTERVAL_MS - 1);
    expect(await streamsWaiting(app)).toEqual([first, second]);
    clock.advance(1);
    expect(await streamsWaiting(app)).toEqual([third, first, second]);
    clock.advance(ROUND_LOOK_INTERVAL_MS);
    expect(await streamsWaiting(app)).toEqual([third, first, second]);
  });

  it("keeps the place of a round that is put off until its next look", async () => {
    const { app, clock } = await askThirdFirstAndSecond();
    const { id } = await lastRoundAskedBy(app, third);
    const { next } = lookAgainAtLineOfRounds(app);
    expect(next).toEqual({ kind: "look", at: clock.now() + ROUND_LOOK_INTERVAL_MS });
    await app.store.transaction((tx) => tx.postponeEffect(id, next.at));
    expect(await streamsWaiting(app)).toEqual([third, first, second]);
  });
});

async function openShopWaitingForTrunk() {
  const shop = openShop();
  breakTrunk(shop.world);
  await askForWork(shop.app, books, maps);
  return shop;
}

async function pendingRoundOf(app: ReturnType<typeof openShop>["app"], stream: typeof books) {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const round = pending.find((each) => each.stream === stream);
  if (round === undefined) throw new Error(`The stream ${stream} waits for nothing.`);
  return round;
}

async function passTrunkAndTakeUp(shop: ReturnType<typeof openShop>, pending: PendingEffect) {
  const { app, checks, project } = shop;
  checks.onChecks = () => ({ kind: "passed" });
  const [red] = await app.store.transaction((tx) => tx.checksOnTrunkOf(pending.origin));
  if (red?.kind !== "red") throw new Error("The trunk is not red.");
  await askTrunk(app, project, red, red);
  await dispatch(app, pending);
}

async function streamsToldStuck({ app, project }: ReturnType<typeof openShop>) {
  return [...(await findJobsToldStuckNow(app, await streamsOf(app, project))).keys()];
}

describe("a round whose stream waits for a refused trunk", () => {
  it("is out of the line, also when its next look is due, until the stream is back from the wait", async () => {
    const { app, clock, ...shop } = await openShopWaitingForTrunk();
    clock.advance(MS_PER_MINUTE);
    const ofBooks = await pendingRoundOf(app, books);
    expect(ofBooks.retryAt).toBeLessThanOrEqual(clock.now());
    expect(await readLine(app)).toEqual({ waiting: [], sent: [] });

    await passTrunkAndTakeUp({ ...shop, app, clock }, ofBooks);
    expect(await streamsWaiting(app)).toEqual([books]);
  });

  it("is a new one to send once the trunk passed, under a name of its own that the next boros gives it too", async () => {
    const shop = await openShopWaitingForTrunk();
    const { app } = shop;
    const ofBooks = await recordRoundSent(app, books, commitSent("a"));
    const ofMaps = await recordRoundSent(app, maps, commitSent("b"));
    const { waiting, sent } = await readLine(app);
    expect(waiting).toEqual([]);
    expect(sent.map(({ round }) => round)).toEqual([ofMaps, ofBooks]);

    await passTrunkAndTakeUp(shop, await pendingRoundOf(app, books));
    const renewed = EffectIdSchema.parse(app.ids.of(JSON.stringify([ofBooks, 1])));
    const line = await readLine(app);
    expect(line).toEqual({
      waiting: [{ round: renewed, stream: books, purpose: "change", isStreamUrgent: false }],
      sent: [{ round: ofMaps, commit: commitSent("b"), sentAt: 1_000 }],
    });
    expect(await readLine({ ...app, ids: sequentialIds("next") })).toEqual(line);

    await recordRoundSent(app, books, commitSent("c"), renewed);
    expect((await readLine(app)).sent).toEqual([
      { round: ofMaps, commit: commitSent("b"), sentAt: 1_000 },
      { round: renewed, commit: commitSent("c"), sentAt: 1_000 },
    ]);
  });

  it("holds the line under its new name, and is not told stuck, though it was under the old one", async () => {
    const shop = await openShopWaitingForTrunk();
    const { app } = shop;
    const old = await recordRoundSent(app, books, commitSent("a"));
    await recordLastRoundToldStuck(app, books);
    expect(await streamsToldStuck(shop)).toEqual([]);
    await passTrunkAndTakeUp(shop, await pendingRoundOf(app, books));
    const renewed = EffectIdSchema.parse(app.ids.of(JSON.stringify([old, 1])));
    expect(await streamsWaiting(app)).toEqual([books]);
    expect(await streamsToldStuck(shop)).toEqual([]);

    await recordRoundSent(app, books, commitSent("c"), renewed);
    expect((await readLine(app)).sent).toEqual([{ round: renewed, commit: commitSent("c"), sentAt: 1_000 }]);
    await recordLastRoundToldStuck(app, books);
    expect(await readLine(app)).toEqual({ waiting: [], sent: [] });
    expect(await streamsToldStuck(shop)).toEqual([books]);
  });
});
