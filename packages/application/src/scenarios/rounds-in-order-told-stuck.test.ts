import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import { first, kindsInLogOf, second, third } from "../testing/entry-line.ts";
import { recordLastRoundToldStuck, recordStuckRoundWentOn } from "../testing/rounds-asked.ts";
import {
  countRoundsSentBy,
  type JobsAtForge,
  openWithFirstAtForge,
  partsOfShopInOrder,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";

async function openWithFirstToldStuck(parts = partsOfShopInOrder()) {
  const shop = await openWithFirstAtForge(parts);
  const asked = shop.checks.askedForJobs.length;
  await recordLastRoundToldStuck(shop.app, first);
  return { ...shop, askedSinceToldStuck: () => shop.checks.streamsAskedForJobs().slice(asked) };
}

describe("the line of rounds, when the log says that a round at the forge is told stuck", () => {
  it.each<{ jobs: JobsAtForge }>([{ jobs: "job_waits" }, { jobs: "not_listed" }])(
    "sends the next one and no other, and does not ask the forge about the stuck one, whose jobs are $jobs",
    async ({ jobs }) => {
      const shop = await openWithFirstToldStuck();
      shop.checks.jobsOf.set(first, jobs).set(second, "job_waits");
      await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
      expect(shop.sent()).toEqual([first, second]);
      expect(shop.askedSinceToldStuck()).toEqual([]);
    },
  );

  it("sends the third when the two before it are told stuck, and asks the forge nothing", async () => {
    const shop = await openWithFirstToldStuck();
    shop.checks.jobsOf.set(second, "job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second]);
    await recordLastRoundToldStuck(shop.app, second);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second, third]);
    expect(shop.askedSinceToldStuck()).toEqual([]);
  });

  it("is held by another round that waits and was not told stuck, the only one the forge is asked about", async () => {
    const shop = await openWithFirstToldStuck();
    shop.checks.jobsOf.set(second, "job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    await shop.letTimePass(60 * MS_PER_MINUTE);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second]);
    expect(shop.askedSinceToldStuck()).toEqual([second, second]);

    shop.checks.jobsOf.set(second, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second, third]);
  });

  it("is held again by a job that waits of a round that went on", async () => {
    const shop = await openWithFirstToldStuck();
    shop.checks.jobsOf.set(second, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second]);
    await recordStuckRoundWentOn(shop.app, first);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second]);
    expect(shop.askedSinceToldStuck()).toEqual([second, first]);

    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second, third]);
  });

  it("has the same next round sent by a boros that starts anew on the same store", async () => {
    const parts = partsOfShopInOrder();
    parts.checks.jobsOf.set(second, "job_waits");
    const shop = await openWithFirstToldStuck(parts);
    const next = serveShopInOrder(parts);
    await next.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(next.sent().filter((stream) => stream !== first)).toEqual([second]);
    expect(shop.askedSinceToldStuck()).toEqual([]);
    expect(await countRoundsSentBy(next.app, first)).toBe(1);
    expect(await countRoundsSentBy(next.app, second)).toBe(1);
    expect(await countRoundsSentBy(next.app, third)).toBe(0);
  });

  it("is held by a job that waits for hours when no log says that its round is told stuck", async () => {
    const shop = await openWithFirstAtForge();
    const asked = shop.checks.askedForJobs.length;
    await shop.letTimePass(120 * MS_PER_MINUTE);
    expect(await kindsInLogOf(shop.app, first)).not.toContain("ChecksToldStuck");
    expect(shop.sent()).toEqual([first]);
    expect(shop.checks.streamsAskedForJobs().slice(asked)).toEqual([first]);
  });
});
