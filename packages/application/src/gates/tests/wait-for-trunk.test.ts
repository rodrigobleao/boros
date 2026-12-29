import { EffectIdSchema, EffectSchema, type Instant, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type CheckOnTrunk, CheckOnTrunkSchema } from "../../merge/check-on-trunk.ts";
import type { PendingEffect } from "../../ports.ts";
import { BUILD, breakTrunk, openShop } from "../../testing/red-trunk.ts";
import {
  goOnWaitingForTrunk,
  type NextOfWaitForTrunk,
  settleWaitForTrunk,
  TRUNK_LOOK_INTERVAL_MS,
} from "../wait-for-trunk.ts";

function openShopWithRedTrunk() {
  const shop = openShop();
  breakTrunk(shop.world);
  const { project, world, clock } = shop;
  const origin = { organization: project.organization, project: project.id };
  const asked = { ...origin, trunk: world.trunk, gate: "verify", timesAsked: 1, returned: [] };
  const red = CheckOnTrunkSchema.parse({
    ...asked,
    kind: "red",
    waiting: ["of-books", "of-maps"],
    foundAt: clock.now(),
    askedAt: clock.now(),
    printed: "1 failed",
  });
  const passed = CheckOnTrunkSchema.parse({ ...asked, kind: "passed", waiting: ["of-books"] });
  return { ...shop, origin, red, passed, pace: shop.policy.revisit.afterMinutes * MS_PER_MINUTE };
}

describe("a stream that waits for a red trunk, at its next look", () => {
  const lookAfter = async (ms: number, check: "red" | "passed", landed?: string) => {
    const shop = openShopWithRedTrunk();
    if (landed) shop.world.memory.repository.land(BUILD, landed);
    shop.clock.advance(ms);
    const { type, next } = await goOnWaitingForTrunk(shop.app, shop.project, shop[check]);
    expect(type).toBe("WaitForTrunk");
    return { ...shop, next, now: shop.clock.now(), trunksOffered: shop.world.trunkOffers.commits.length };
  };

  it("looks again a minute later while the trunk stands, and asks nothing", async () => {
    const { next, now, trunksOffered } = await lookAfter(1, "red");
    expect(next).toEqual({ kind: "look", at: now + TRUNK_LOOK_INTERVAL_MS });
    expect(trunksOffered).toBe(0);
  });

  it("looks again when the check is due to be asked, when that comes before the minute is over", async () => {
    const { pace } = openShopWithRedTrunk();
    const { next, now } = await lookAfter(pace - 1, "red");
    expect(next).toEqual({ kind: "look", at: now + 1 });
  });

  it("asks the check about the trunk once that is due, and looks again at once", async () => {
    const { pace } = openShopWithRedTrunk();
    const { next, now, trunksOffered } = await lookAfter(pace, "red");
    expect(next).toEqual({ kind: "look", at: now });
    expect(trunksOffered).toBe(1);
  });

  it.each([
    { why: "the trunk moved", check: "red", landed: "works again\n" },
    { why: "the check passes there since", check: "passed", landed: undefined },
  ] as const)("comes back from that check once $why, and asks nothing", async ({ check, landed }) => {
    const { next, trunksOffered, ...shop } = await lookAfter(1, check, landed);
    expect(next).toEqual({ kind: "return", from: shop[check] });
    expect(trunksOffered).toBe(0);
  });
});

describe("what came of a look at a stream that waits for a red trunk, once recorded", () => {
  const settleWait = async (nextOf: (red: CheckOnTrunk, now: Instant) => NextOfWaitForTrunk) => {
    const { app, clock, origin, red } = openShopWithRedTrunk();
    const pending: PendingEffect = {
      id: EffectIdSchema.parse("of-books"),
      stream: StreamIdSchema.parse("books"),
      origin,
      effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 3, purpose: "integration" }),
    };
    const other = CheckOnTrunkSchema.parse({ ...red, gate: "static" });
    await app.store.transaction(async (tx) => {
      await tx.enqueue([pending]);
      await tx.postponeEffect(pending.id, clock.now());
      for (const check of [red, other]) await tx.keepCheckOnTrunk(check);
    });
    clock.advance(1);
    const now = clock.now();
    await app.store.transaction((tx) => settleWaitForTrunk(tx, pending, nextOf(red, now)));
    const kept = await app.store.transaction(async (tx) => ({
      pending: await tx.pendingEffects(),
      checks: await tx.checksOnTrunkOf(origin),
    }));
    return { kept, pending, red, other, now };
  };

  it("is the instant of the next look, and the stream goes on waiting", async () => {
    const { kept, pending, red, other, now } = await settleWait((_, instant) => ({
      kind: "look",
      at: instant,
    }));
    expect(kept).toStrictEqual({ pending: [{ ...pending, retryAt: now }], checks: [red, other] });
  });

  it("is that the stream came back from that check alone, and is due as one that was never begun", async () => {
    const { kept, pending, red, other } = await settleWait((from) => ({ kind: "return", from }));
    const left = { ...red, waiting: ["of-maps"], returned: ["of-books"] };
    expect(kept).toStrictEqual({ pending: [pending], checks: [left, other] });
  });
});
