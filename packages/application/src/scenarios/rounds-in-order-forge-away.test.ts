import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import { first, further, second, third } from "../testing/entry-line.ts";
import {
  ABOUT_JOBS,
  type JobsAtForge,
  openWithFirstAtForge,
  type PartsOfShop,
  partsOfShopInOrder,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";

const FORGE_DID_NOT_ANSWER = `${ABOUT_JOBS} could not be read, and the next round of checks is not held back for it: The forge did not answer.`;

const tellingsAboutJobs = ({ troubles }: PartsOfShop) =>
  troubles.told.filter(({ about }) => about === ABOUT_JOBS).map(({ wrong }) => wrong);

describe("the line of rounds, when the forge does not say what waits", () => {
  it("has every round leave, one after the other, and tells it as a trouble until the forge answers", async () => {
    const parts = partsOfShopInOrder();
    for (const stream of [first, second, third]) parts.checks.jobsOf.set(stream, "forge_away");
    const shop = serveShopInOrder(parts);
    await shop.ask(first, second);
    expect(shop.sent()).toEqual([first, second]);
    expect(tellingsAboutJobs(shop)).toEqual([[FORGE_DID_NOT_ANSWER]]);
    await shop.ask(third);
    expect(shop.sent()).toEqual([first, second, third]);
    expect(parts.troubles.lastToldOf(ABOUT_JOBS)).toEqual([FORGE_DID_NOT_ANSWER]);
    expect(parts.troubles.kindOfEachSubject.get(ABOUT_JOBS)).toBe("ended");

    parts.checks.jobsOf.set(first, "no_job_waits").set(second, "no_job_waits").set(third, "job_waits");
    await shop.ask(further);
    expect(shop.sent()).toEqual([first, second, third]);
    expect(parts.troubles.lastToldOf(ABOUT_JOBS)).toEqual([]);
  });

  it.each<{ newest: JobsAtForge; older: JobsAtForge; leaves: StreamId[] }>([
    { newest: "forge_away", older: "no_job_waits", leaves: [third] },
    { newest: "no_job_waits", older: "forge_away", leaves: [third] },
    { newest: "forge_away", older: "forge_away", leaves: [third] },
    { newest: "forge_away", older: "job_waits", leaves: [] },
  ])(
    "tells the trouble once in a look, and sends $leaves, when the newest round is $newest and the older one $older",
    async ({ newest, older, leaves }) => {
      const shop = await openWithFirstAtForge();
      shop.checks.jobsOf.set(first, "no_job_waits");
      await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
      expect(shop.sent()).toEqual([first, second]);
      shop.checks.jobsOf.set(second, newest).set(first, older);
      const toldBefore = tellingsAboutJobs(shop).length;
      const askedBefore = shop.checks.askedForJobs.length;
      await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
      expect(shop.checks.streamsAskedForJobs().slice(askedBefore)).toEqual([second, first]);
      expect(shop.sent()).toEqual([first, second, ...leaves]);
      expect(tellingsAboutJobs(shop).slice(toldBefore)).toEqual([[FORGE_DID_NOT_ANSWER]]);
    },
  );

  it("tells nothing of the forge when no round was sent and it was not asked", async () => {
    const shop = serveShopInOrder(partsOfShopInOrder());
    await shop.ask(first);
    expect(shop.sent()).toEqual([first]);
    expect(shop.checks.askedForJobs).toEqual([]);
    expect(tellingsAboutJobs(shop)).toEqual([]);
  });
});
