import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { gateRefusalBehindPark } from "../../gates/gate-refusal-behind-park.ts";
import { tellStreamsOfLately } from "../../improve/reading-mends.ts";
import { shelveParked } from "../../improve/shelve.ts";
import { findWhenLastWorkEnded } from "../../orders/work-under-drain.ts";
import { streamOf } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { shopThatIsDrained } from "../../testing/drains-told.ts";
import { NO_REPLAN_POLICY, TEST_POLICY, TEST_PROJECT, type TestApplication } from "../../testing/fakes.ts";
import { drainOn, ON_SHOP, readOrdersIn } from "../../testing/orders-to-hold-back.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { sayUrgency } from "../../testing/urgency.ts";
import { stoppedOf } from "../history.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const cancel = { type: "CancelStream", why: "Not now." } as const;
const policy = PolicySchema.parse({ ...NO_REPLAN_POLICY, workspaces: { shelveAfterDays: 3 } });

async function parkedForItsTests() {
  const shop = shopThatIsDrained({ policy });
  shop.app.world.onGates = () => ({ kind: "failed", ...REFUSAL });
  await plan(shop.app, stream, oneStep);
  await runUntilIdle(shop.app);
  expect(await statusOf(shop.app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
  return shop;
}

async function sayUrgencyAndTakeItBack(app: TestApplication): Promise<void> {
  for (const urgent of [true, false])
    expect(await sayUrgency(app, stream, urgent)).toMatchObject({ kind: "accepted" });
  const types = (await historyOf(app, stream)).map(({ body }) => body.type);
  expect(types.slice(-3)).toEqual(["StreamParked", "UrgencySaid", "UrgencyTakenBack"]);
}

async function idsOfNoticesThatWait(app: TestApplication): Promise<string[]> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.filter(({ effect }) => effect.kind === "Announce").map(({ id }) => id);
}

describe("a parked stream of which urgency was said and taken back later", () => {
  it("was last changed when it was parked, and is parked for the same refusal", async () => {
    const { app, clock } = await parkedForItsTests();
    const before = await streamOf(app, TEST_PROJECT, stream);
    clock.advance(MS_PER_MINUTE);
    await sayUrgencyAndTakeItBack(app);
    const after = await streamOf(app, TEST_PROJECT, stream);
    expect(before?.updatedAt).toBeDefined();
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(gateRefusalBehindPark(after?.history ?? [])).toEqual(REFUSAL);
  });

  it("gives its folder back as many days after its park as without it", async () => {
    const { app, clock } = await parkedForItsTests();
    clock.advance(3 * MS_PER_DAY);
    await sayUrgencyAndTakeItBack(app);
    expect((await shelveParked(app, TEST_PROJECT)).shelved).toEqual([]);
    clock.advance(1);
    expect((await shelveParked(app, TEST_PROJECT)).shelved).toEqual([stream]);
  });

  it("keeps the notice of its park, and has the ones of its ends under the same ids", async () => {
    const idsOfTwoEnds = async (isUrgencySaid: boolean) => {
      const { app } = shopThatIsDrained();
      await plan(app, stream, oneStep);
      await tell(app, stream, cancel);
      const ofFirst = await idsOfNoticesThatWait(app);
      if (isUrgencySaid) await sayUrgencyAndTakeItBack(app);
      expect(await idsOfNoticesThatWait(app)).toEqual(ofFirst);
      await tell(app, stream, { type: "ResumeStream" });
      await tell(app, stream, cancel);
      return [...ofFirst, ...(await idsOfNoticesThatWait(app))];
    };
    const ids = await idsOfTwoEnds(false);
    expect(new Set(ids).size).toBe(2);
    expect(await idsOfTwoEnds(true)).toEqual(ids);
  });

  it("was parked at the same instant, and taken up by boros as many times", () => {
    const at = (minute: number, body: unknown): [number, unknown] => [minute * MS_PER_MINUTE, body];
    const stop = parked("The forge is away.", "effect_failed");
    const bodies = [at(1, planned()), at(2, stop), at(3, { type: "StreamResumed" }), at(4, stop)];
    const history = historyOfBodies(stream, [
      ...bodies,
      at(5, { type: "UrgencySaid" }),
      at(6, { type: "UrgencyTakenBack" }),
    ]);
    expect(stoppedOf(history)?.at).toBe(4 * MS_PER_MINUTE);
    expect(stoppedOf(history)).toEqual(stoppedOf(historyOfBodies(stream, bodies)));
  });

  it("was last heard of when it was parked, among the streams that something happened in lately", async () => {
    const { app, clock } = await parkedForItsTests();
    clock.advance(9 * MS_PER_DAY);
    await sayUrgencyAndTakeItBack(app);
    const days = { since: clock.now(), until: clock.now() };
    expect(tellStreamsOfLately([await historyOf(app, stream)], days).streams).toEqual([]);
  });

  it("ended its work when it was parked, as the notice of a drain says it", async () => {
    const { app, clock } = shopThatIsDrained({ policy: TEST_POLICY });
    await plan(app, stream, oneStep);
    await drainOn(app, ON_SHOP, stream);
    clock.advance(MS_PER_MINUTE);
    const parkedAt = InstantSchema.parse(clock.now());
    await tell(app, stream, cancel);
    clock.advance(MS_PER_MINUTE);
    await sayUrgencyAndTakeItBack(app);
    const [order] = await readOrdersIn(app.store, ON_SHOP);
    if (order?.kind !== "drain") throw new Error("No drain was kept.");
    expect(await app.store.transaction((tx) => findWhenLastWorkEnded(tx, app, order))).toBe(parkedAt);
  });
});
