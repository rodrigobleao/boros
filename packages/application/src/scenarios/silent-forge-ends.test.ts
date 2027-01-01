import { MAX_SUMMARY_CHARS, MS_PER_SECOND, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, type TestApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { readWhatPauseKeeps } from "../testing/pauses-given.ts";
import { MARK_OF_PRINTED_KEY, TEXT_WITH_KEY } from "../testing/printed-keys.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import {
  CALL_WITHOUT_ANSWER,
  readOnlyPendingEffect,
  readPendingEffects,
  shopAtSilentForge,
} from "../testing/silent-forge.ts";

const NOT_JUDGED = "The checks at the remote did not judge the commit.";
const notJudged = () => new Error(NOT_JUDGED);
const silent = (words = CALL_WITHOUT_ANSWER) => new ForgeGaveNoAnswer(words);

async function askWithFailures(failures: readonly (() => Error)[], policy = TEST_POLICY) {
  const shop = shopAtSilentForge({ policy });
  const { app, checks, clock } = shop;
  checks.failureAt = () => failures[checks.judged.length - 1]?.();
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const readAgainAfter = async (seconds: number) => {
    clock.advance(seconds * MS_PER_SECOND - 1);
    const asked = checks.judged.length;
    await runUntilIdle(app);
    expect(checks.judged).toHaveLength(asked);
    clock.advance(1);
    await runUntilIdle(app);
    expect(checks.judged).toHaveLength(asked + 1);
  };
  return { ...shop, readAgainAfter };
}

const countedOf = async (app: TestApplication) => (await readWhatPauseKeeps(app)).failures;

describe("a silence of the forge among failures of another kind", () => {
  const { firstPauseSeconds } = TEST_POLICY.effectTries;
  const parked = { status: "parked", reason: "effect_failed", detail: NOT_JUDGED };

  it("leaves the count of two failures as it is, and the third one still gives the effect up", async () => {
    const told = [notJudged, notJudged, silent, silent, notJudged];
    const { app, readAgainAfter } = await askWithFailures(told);
    await readAgainAfter(firstPauseSeconds);
    expect(await countedOf(app)).toEqual([2]);
    await readAgainAfter(2 * firstPauseSeconds);
    await readAgainAfter(15);
    expect(await countedOf(app)).toEqual([2]);
    expect(await readOnlyPendingEffect(app)).toHaveProperty("forgeSilence");

    await readAgainAfter(15);
    expect(await statusOf(app, stream)).toMatchObject(parked);
    expect(await readPendingEffects(app)).toEqual([]);
  });

  it("is over at the first of them, which are counted from one and give up after three tries", async () => {
    const told = [silent, silent, silent, notJudged, notJudged, notJudged];
    const { app, readAgainAfter } = await askWithFailures(told);
    await readAgainAfter(15);
    await readAgainAfter(15);
    await readAgainAfter(30);
    expect(await countedOf(app)).toEqual([1]);
    expect(await readOnlyPendingEffect(app)).not.toHaveProperty("forgeSilence");

    await readAgainAfter(firstPauseSeconds);
    expect((await statusOf(app, stream)).status).toBe("checking");
    await readAgainAfter(2 * firstPauseSeconds);
    expect(await statusOf(app, stream)).toMatchObject(parked);
  });

  it("is another silence after one of them, told from its own beginning", async () => {
    const { app, clock, readAgainAfter } = await askWithFailures([silent, notJudged, () => silent("Later.")]);
    await readAgainAfter(15);
    await readAgainAfter(firstPauseSeconds);
    expect(await readOnlyPendingEffect(app)).toMatchObject({
      forgeSilence: { since: clock.now(), firstFailure: "Later." },
      retryAt: clock.now() + 15 * MS_PER_SECOND,
    });
  });
});

describe("a silence of the forge that ends with a refusal", () => {
  it("leaves nothing behind, and the refusal counts as any other", async () => {
    const { app, clock, checks, readAgainAfter } = await askWithFailures([silent, silent]);
    await readAgainAfter(15);
    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: "expected 2, got 3" });
    checks.failureAt = () => (checks.judged.length === 3 ? undefined : silent("Later."));
    clock.advance(15 * MS_PER_SECOND);
    await runUntilIdle(app);
    expect(checks.judged).toHaveLength(4);
    const kinds = (await historyOf(app, stream)).map(({ body }) => body.type);
    expect(kinds.filter((kind) => kind.startsWith("GatesAsked"))).toEqual(["GatesAskedAgain"]);
    const { forgeSilence } = await readOnlyPendingEffect(app);
    expect(forgeSilence).toEqual({ since: clock.now(), firstFailure: "Later." });
  });
});

describe("the words and the pauses of a silence", () => {
  it("are those of its first failure, without the key that it held", async () => {
    const { app, readAgainAfter } = await askWithFailures([() => silent(TEXT_WITH_KEY), silent]);
    await readAgainAfter(15);
    const { forgeSilence } = await readOnlyPendingEffect(app);
    expect(forgeSilence?.firstFailure).toBe(`the first line\n${MARK_OF_PRINTED_KEY}\nthe last line`);
  });

  it("are cut to the length of any other failure", async () => {
    const { app } = await askWithFailures([() => silent("x".repeat(MAX_SUMMARY_CHARS + 1))]);
    const { forgeSilence } = await readOnlyPendingEffect(app);
    expect(forgeSilence?.firstFailure).toBe("x".repeat(MAX_SUMMARY_CHARS));
  });

  it("are never longer than the policy says", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, forgeReads: { maxPauseSeconds: 20 } });
    const { readAgainAfter } = await askWithFailures([silent, silent, silent, silent, silent], policy);
    for (const seconds of [15, 15, 20, 20]) await readAgainAfter(seconds);
  });
});

describe("an effect that waits for no checks", () => {
  it("counts the silence of a forge as any failure, and is given up after three tries", async () => {
    const { app, clock } = shopAtSilentForge();
    let tries = 0;
    app.world.seal = async () => {
      tries += 1;
      throw silent();
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await countedOf(app)).toEqual([1]);
    expect(await readOnlyPendingEffect(app)).not.toHaveProperty("forgeSilence");
    await runPastPauses(app, clock);
    expect(tries).toBe(3);
    const parked = { status: "parked", reason: "effect_failed", detail: CALL_WITHOUT_ANSWER };
    expect(await statusOf(app, stream)).toMatchObject(parked);
  });
});
