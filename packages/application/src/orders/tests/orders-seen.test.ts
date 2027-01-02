import { describe, expect, it } from "vitest";
import { endOfLog } from "../../service/follow.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  drainNaming,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  ON_SHOP_OF_RIVAL,
  PAUSE,
} from "../../testing/orders-to-hold-back.ts";
import { oneStep, plan, stream } from "../../testing/requests.ts";
import { withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { giveOrderToHoldBack, liftOrderToHoldBack } from "../give-order.ts";
import { lookAtLogAndOrders } from "../orders-seen.ts";

describe("the look at the log and the orders", () => {
  it.each([
    ["the installation", ON_INSTALLATION],
    ["one project", ON_SHOP],
    ["the other project", ON_BLOG],
  ])("sees an order of %s given, changed and lifted, though none moves the log", async (_what, scope) => {
    const app = withBlogBesideShop(testApplication({}));
    await plan(app, stream, oneStep);
    const end = await endOfLog(app);
    const before = await lookAtLogAndOrders(app);
    expect(before).toMatchObject({ endOfLog: end, isAnyOrderStanding: false });
    expect(await lookAtLogAndOrders(app)).toEqual(before);

    await giveOrderToHoldBack(app, scope, PAUSE);
    const paused = await lookAtLogAndOrders(app);
    await giveOrderToHoldBack(app, scope, drainNaming());
    const drained = await lookAtLogAndOrders(app);
    await liftOrderToHoldBack(app, scope);
    const lifted = await lookAtLogAndOrders(app);

    const looks = [before, paused, drained, lifted];
    expect(looks.map(({ isAnyOrderStanding }) => isAnyOrderStanding)).toEqual([false, true, true, false]);
    expect(new Set(looks.map(({ markOfOrders }) => markOfOrders)).size).toBe(looks.length);
    expect(looks.map(({ endOfLog: seen }) => seen)).toEqual(looks.map(() => end));
  });

  it("sees that the log grew, and no order of a project that this boros does not work on", async () => {
    const app = testApplication({});
    const before = await lookAtLogAndOrders(app);
    await giveOrderToHoldBack(app, ON_SHOP_OF_RIVAL, PAUSE);
    expect(await lookAtLogAndOrders(app)).toEqual(before);
    await plan(app, stream, oneStep);
    expect(await lookAtLogAndOrders(app)).toEqual({ ...before, endOfLog: await endOfLog(app) });
    expect(await endOfLog(app)).toBeGreaterThan(before.endOfLog);
  });
});
