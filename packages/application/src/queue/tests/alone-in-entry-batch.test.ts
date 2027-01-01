import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { keepByHand, readKnown } from "../../testing/batches-kept.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { PROJECT_WITH_ENTRY_GATE } from "../../testing/entry-gates.ts";
import { entriesInOrder, first, second } from "../../testing/entry-line.ts";
import { TEST_PROJECT, type TestApplication } from "../../testing/fakes.ts";
import {
  leaveStreamsInLine,
  letStreamsEnterTogether,
  readStanding,
  THREE,
} from "../../testing/put-in-batch.ts";
import { historyOf, letWorkSettle, oneStep, plan, statusOf, tell, until } from "../../testing/requests.ts";

async function readBodiesOfFirst(app: TestApplication) {
  return (await historyOf(app, first)).map(({ body }) => body);
}

describe("a stream that is alone in the line", () => {
  it.each([
    { where: "with checks at the remote", project: PROJECT_CHECKED_ONCE_WHOLE },
    { where: "without them", project: TEST_PROJECT },
    { where: "with an unheld gate and pull requests", project: PROJECT_WITH_ENTRY_GATE },
  ])("enters with the log of one in a project that keeps no batch, $where", async ({ project }) => {
    const enterAlone = async (shop: Awaited<ReturnType<typeof leaveStreamsInLine>>) => {
      shop.app.world.memory.repository.land("notes.txt", "from elsewhere\n");
      await shop.goOn();
      expect(entriesInOrder(shop.app)).toEqual([first]);
      return { log: await readBodiesOfFirst(shop.app), putWhole: shop.putWhole, judged: shop.checks.judged };
    };
    const today = await enterAlone(await leaveStreamsInLine({ streams: [first], project }));
    const shop = await letStreamsEnterTogether({ streams: [first], project });
    expect(await enterAlone(shop)).toEqual(today);
    expect((await readStanding(shop.app)).standing).toEqual([]);
    expect(shop.putOn).toEqual([]);
  });

  it("goes on so while it waits for the remote, though another joins the line meanwhile", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first] });
    const { app, checks } = shop;
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    const judgedBefore = checks.judged.length;
    checks.holdNext(1);
    shop.letPauseEnd();
    const news = handNews();
    const working = runUntilIdle(app, news.asked);
    await until(() => checks.judged.length === judgedBefore + 1);
    await plan(app, second, oneStep);
    news.raise();
    await letWorkSettle();
    expect((await statusOf(app, second)).status).toBe("integrating");
    checks.letGo();
    await working;
    expect(entriesInOrder(app)).toEqual([first, second]);
    expect(shop.putOn).toEqual([]);
  });

  it("is put on the trunk with its own commits first when its branch holds those of another", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app } = shop;
    await shop.goOn();
    await tell(app, first, { type: "CancelStream" });
    await shop.goOn();
    expect(entriesInOrder(app)).toEqual([second]);
    expect(shop.putOn.at(-1)).toEqual([second, "trunk"]);
    expect(app.world.memory.trunkFile(`src/${first}.ts`)).toBeUndefined();
    expect((await readKnown(app))?.batch.putOnAnother).toEqual([]);
  });

  it("lets one that joins the line during the gates of the first follow it", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first] });
    const { app } = shop;
    const { putOn, putWhole } = shop;
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    app.world.onGate = (_, __, { workspace }) => {
      if (workspace.stream === first) throw new Error("The disk was away.");
      return { kind: "passed" };
    };
    await shop.goOn();
    expect(await statusOf(app, first)).toMatchObject({ status: "reverifying", awaits: "gates" });
    expect({ putOn, putWhole }).toEqual({ putOn: [], putWhole: [first] });

    await plan(app, second, oneStep);
    await shop.goOn();
    expect((await statusOf(app, second)).status).toBe("integrating");
    app.world.onGate = () => ({ kind: "passed" });
    await shop.goOn();
    expect(await readStanding(app)).toMatchObject({ stage: "closed", standing: [first, second] });
    expect(putWhole).toEqual([first]);
  });

  it.each([
    { where: "the record lets only one enter at a time", batch: { nextMayHave: 1 } },
    { where: "nothing is kept of a batch", batch: undefined },
  ])("goes on so, one after the other, while $where", async ({ batch }) => {
    const shop = await leaveStreamsInLine();
    if (batch) await keepByHand(shop.app, batch);
    await shop.goOn();
    expect(entriesInOrder(shop.app)).toEqual(THREE);
    expect(shop.putOn).toEqual([]);
    expect((await readKnown(shop.app)) === undefined).toBe(batch === undefined);
  });
});
