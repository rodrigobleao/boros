import { MAX_REMOTE_REFUSAL_DETAIL_CHARS, MS_PER_MINUTE, MS_PER_SECOND, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { positionsInEntryLine } from "../merge/entry-line.ts";
import { streamsOf } from "../service/front.ts";
import { DONE } from "../testing/endings.ts";
import { TEST_POLICY, type TestApplication } from "../testing/fakes.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  countRunsOf,
  maps,
  mending,
  openShop,
  policyWith,
  prices,
  refusalsOf,
  shopWhoseTrunkBreaks,
  trunksAsked,
  WHAT_VERIFY_PRINTS,
  workAfter,
} from "../testing/red-trunk.ts";
import { statusOf } from "../testing/requests.ts";

const statusesOf = async (app: TestApplication, ...streams: StreamId[]) =>
  Promise.all(streams.map(async (stream) => (await statusOf(app, stream)).status));

describe("a trunk that turns red for a check while three streams are at work", () => {
  it("parks none, costs the first one attempt and the others nothing, holds no place, and all enter by themselves once a fourth mends it", async () => {
    const shop = openShop();
    const { app, world } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps, prices);

    expect(await statusesOf(app, books, maps, prices)).toEqual(["checking", "checking", "checking"]);
    expect(await countRefusals(app, books, maps, prices)).toEqual([1, 0, 0]);
    expect(trunksAsked(app)).toBe(1);

    await workAfter(shop, 1);
    await askForWork(app, mending);
    expect(await statusesOf(app, mending, books)).toEqual(["merged", "checking"]);

    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
    expect(await statusesOf(app, books, maps, prices)).toEqual(["merged", "merged", "merged"]);
    expect(await countRefusals(app, books, maps, prices)).toEqual([1, 0, 0]);
    expect([books, maps, prices, mending].map((stream) => countRunsOf(app, stream))).toEqual([2, 1, 1, 1]);
    expect(trunksAsked(app)).toBe(1);
  });

  it("costs no more when the three are refused at once and each refusal is asked again first", async () => {
    const shop = openShop(shopWhoseTrunkBreaks({ policy: TEST_POLICY }));
    const { app, world } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps, prices);
    expect(await statusesOf(app, books, maps, prices)).toEqual(["checking", "checking", "checking"]);

    await workAfter(shop, 1);
    await askForWork(app, mending);
    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
    expect(await statusesOf(app, books, maps, prices)).toEqual(["merged", "merged", "merged"]);
    const refusals = (await Promise.all([books, maps, prices].map((each) => refusalsOf(app, each)))).flat();
    expect(refusals.filter(({ type }) => type === "GatesFailed").length).toBeLessThanOrEqual(1);
  });

  it("asks nothing of the forge about a stream that waits, until the trunk moved", async () => {
    const shop = openShop();
    const { app, checks, world } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps);
    const judged = checks.judged.length;

    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS - 1);
    world.memory.repository.land(BUILD, "works again\n");
    expect(await statusesOf(app, maps)).toEqual(["checking"]);
    expect(checks.judged).toHaveLength(judged);

    await workAfter(shop, 1);
    expect(await statusesOf(app, books, maps)).toEqual(["merged", "merged"]);
    expect(trunksAsked(app)).toBe(1);
  });
});

describe("a stream that was asked for after the trunk was found red", () => {
  it("is refused as ever when its mend is not enough, is told that the trunk is refused without it, corrects it and enters", async () => {
    const shop = openShop();
    const { app, world } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps);
    const redTrunk = world.trunk;
    const { onRun } = world;
    world.onRun = (request) => {
      if (request.workspace.stream !== mending || request.attempt > 1) return onRun(request);
      return DONE;
    };
    await workAfter(shop, 1);
    await askForWork(app, mending);

    expect(await statusesOf(app, mending)).toEqual(["merged"]);
    const told = `The trunk at ${redTrunk} is refused by the same check, verify, without the change of this stream, and what it printed there ends so:\n${WHAT_VERIFY_PRINTS}`;
    expect(await refusalsOf(app, mending)).toEqual([
      {
        type: "GatesFailed",
        purpose: "change",
        gate: "verify",
        detail: `${WHAT_VERIFY_PRINTS}\n${told}`,
        trunkUnder: redTrunk,
      },
    ]);
    const again = world.requests.findLast(({ workspace }) => workspace.stream === mending);
    expect(`${again?.brief.opening}\n${again?.brief.followUp}`).toContain(told);
  });

  it("is told so also when both refusals are longer than the log holds, each cut to what fits", async () => {
    const shop = openShop();
    const { app, world, checks } = shop;
    const long = `The check verify refused the work:\n${"x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS)}the last words`;
    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: long });
    await askForWork(app, books, maps);
    await workAfter(shop, 1);
    await askForWork(app, mending);

    const [refused] = await refusalsOf(app, mending);
    if (refused?.type !== "GatesFailed") throw new Error("The stream was not refused.");
    expect(refused.detail).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(refused.detail.startsWith("The check verify refused the work:\n[what came")).toBe(true);
    const [ofStream, ofTrunk] = refused.detail.split(`\nThe trunk at ${world.trunk} is refused by`);
    expect(ofStream?.endsWith("the last words")).toBe(true);
    expect(ofTrunk?.endsWith("the last words")).toBe(true);
  });

  it("is one that was opened later, and not one opened at the instant the trunk was found red", async () => {
    const { app, world } = openShop();
    breakTrunk(world);
    await askForWork(app, books, maps);
    await askForWork(app, prices);
    expect(await countRefusals(app, prices)).toEqual([0]);
    expect(await statusesOf(app, prices)).toEqual(["checking"]);
  });
});

describe("a fault that comes from outside and moves no trunk", () => {
  it("is asked about at the pace of the revisits, with a new commit each time, and the streams are judged again once it is gone", async () => {
    const shop = openShop();
    const { app, checks, world, policy } = shop;
    let isDown = true;
    checks.onChecks = () =>
      isDown ? { kind: "failed", gate: "verify", detail: WHAT_VERIFY_PRINTS } : { kind: "passed" };
    await askForWork(app, books, maps);
    const { trunk } = world;
    const pace = policy.revisit.afterMinutes * MS_PER_MINUTE;

    await workAfter(shop, pace - 1);
    expect(trunksAsked(app)).toBe(1);
    await workAfter(shop, 1);
    expect(trunksAsked(app)).toBe(2);
    expect(await statusesOf(app, books, maps)).toEqual(["checking", "checking"]);

    isDown = false;
    await workAfter(shop, pace - 1);
    expect(world.trunk).toBe(trunk);
    expect(trunksAsked(app)).toBe(2);
    await workAfter(shop, 1);
    expect(trunksAsked(app)).toBe(3);
    expect(await statusesOf(app, books, maps)).toEqual(["merged", "merged"]);
    expect(await countRefusals(app, books, maps)).toEqual([1, 0]);
    expect(countRunsOf(app, maps)).toBe(1);
  });

  it("counts a refusal again on a trunk that passed, and asks that trunk no more", async () => {
    const shop = openShop();
    const { app, checks, world, policy } = shop;
    let isTrunkDown = true;
    checks.onChecks = (commit) =>
      isTrunkDown || !world.trunkOffers.commits.includes(commit)
        ? { kind: "failed", gate: "verify", detail: WHAT_VERIFY_PRINTS }
        : { kind: "passed" };
    await askForWork(app, books, maps);
    expect(await countRefusals(app, maps)).toEqual([0]);

    isTrunkDown = false;
    await workAfter(shop, policy.revisit.afterMinutes * MS_PER_MINUTE);
    const [refused] = await refusalsOf(app, maps);
    expect(refused).toMatchObject({ type: "GatesFailed", detail: WHAT_VERIFY_PRINTS });
    expect(trunksAsked(app)).toBe(2);
  });
});

describe("a stream that waits for a red trunk on its way into it", () => {
  it("leaves the line to the stream that mends the trunk, and enters after it", async () => {
    const policy = policyWith({ maxConcurrentStreams: 2, maxAttemptsPerStep: 1, replan: { times: 0 } });
    const shop = openShop(shopWhoseTrunkBreaks({ policy }));
    const { app, world } = shop;
    const positions = async () => positionsInEntryLine(app, await streamsOf(app, shop.project));
    let isTrunkAway = true;
    world.onIntegrate = (stream) => {
      if (isTrunkAway && stream === maps) throw new Error("The trunk does not answer.");
      return undefined;
    };
    await askForWork(app, maps);
    expect(await statusesOf(app, maps)).toEqual(["integrating"]);
    breakTrunk(world);
    await askForWork(app, books);
    expect([...(await positions()).keys()]).toEqual([maps]);

    isTrunkAway = false;
    await workAfter(shop, policy.effectTries.firstPauseSeconds * MS_PER_SECOND);
    expect(await statusOf(app, maps)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect([...(await positions()).keys()]).toEqual([]);

    await workAfter(shop, 1);
    await askForWork(app, mending);
    expect(await statusesOf(app, mending, maps)).toEqual(["merged", "reverifying"]);

    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
    expect(await statusesOf(app, maps)).toEqual(["merged"]);
    expect(await countRefusals(app, books, maps)).toEqual([1, 0]);
  });
});
