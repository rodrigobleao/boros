import { describe, expect, it } from "vitest";
import { keepOpenTroubles } from "../../log/keep-open-troubles.ts";
import { listTroublesToShow } from "../../log/open-troubles.ts";
import { subjectThatMayWorkAgain } from "../../log/troubles.ts";
import { shopThatTells } from "../../testing/shop-that-tells.ts";
import { BLOG, readStopsOf, stopQueue, withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { leaveOutTroublesOfStops, NoticesOfStopsBesideWork } from "../tell-stopped-queues.ts";

const DISK = subjectThatMayWorkAgain("the disk");
const NOTICE_OF_SHOP = subjectThatMayWorkAgain("the notice of the queue of the project shop");

async function troublesOfTwoStoppedQueues() {
  const app = withBlogBesideShop(shopThatTells().app);
  const keeping = await keepOpenTroubles(app, () => {});
  await stopQueue(app);
  await stopQueue(app, BLOG);
  await new NoticesOfStopsBesideWork(app).tellTroublesAndFindNoticesDue();
  app.troubles.tell(DISK, ["The disk is short."]);
  app.troubles.tell(NOTICE_OF_SHOP, ["The notice was not taken."]);
  await keeping.endAfterLastWrite();
  return { troubles: await listTroublesToShow(app), ofShop: await readStopsOf(app) };
}

const listSubjects = (troubles: readonly { readonly about: string }[]) =>
  troubles.map(({ about }) => about).sort();

describe("the troubles beside the stops that are shown on lines of their own", () => {
  it("are all but the queue of each stop: another queue, the notice of the stop and the rest stay", async () => {
    const { troubles, ofShop } = await troublesOfTwoStoppedQueues();
    expect(ofShop).toHaveLength(1);
    expect(listSubjects(leaveOutTroublesOfStops(troubles, ofShop))).toEqual([
      DISK.about,
      NOTICE_OF_SHOP.about,
      "the queue of the project blog",
    ]);
  });

  it("are all of them, in the order they were given, when no stop is shown", async () => {
    const { troubles } = await troublesOfTwoStoppedQueues();
    expect(troubles).toHaveLength(4);
    expect(leaveOutTroublesOfStops(troubles, [])).toEqual(troubles);
  });
});
