import { describe, expect, it } from "vitest";
import { entriesInOrder, first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import {
  filesOfStreams,
  keepTrunkFromBeingRead,
  letStreamsEnterTogether,
  ONE_TRY_OF_EACH_GATE,
  readFilesOf,
  readStanding,
  refuseRoundsOfSecond,
  type ShopToPut,
  THREE,
} from "../../testing/put-in-batch.ts";
import { statusOf, tell } from "../../testing/requests.ts";

async function expectSecondEnteredAlone({ app }: ShopToPut): Promise<void> {
  const kinds = await kindsInLogOf(app, second);
  expect((await statusOf(app, first)).status).toBe("parked");
  expect(entriesInOrder(app)).toEqual([second]);
  expect(kinds).not.toContain("GatesFailed");
  expect(kinds).not.toContain("StepRetryGranted");
  expect(app.world.memory.trunkFile(`src/${first}.ts`)).toBeUndefined();
}

describe("a stream that is stopped while it stands", () => {
  it.each([
    { stopped: first, others: [second, third] },
    { stopped: second, others: [third, first] },
  ])("has the others put again without its work: $stopped", async ({ stopped, others }) => {
    const shop = await letStreamsEnterTogether();
    const { app } = shop;
    const [front, last] = others;
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    expect((await readStanding(app)).standing).toEqual(THREE);
    expect((await tell(app, stopped, { type: "CancelStream" })).kind).toBe("accepted");
    await shop.goOn();
    expect(await readStanding(app)).toEqual({
      stage: "closed",
      standing: others,
      left: [],
      putOnAnother: [last],
    });
    expect(front && readFilesOf(app, front)).toEqual(front && filesOfStreams(front));
    expect(last && readFilesOf(app, last)).toEqual(filesOfStreams(...others));
    for (const id of others) expect(await statusOf(app, id)).toMatchObject({ attempt: 1 });
    expect(shop.putWhole).toEqual([]);
  });

  it("does not stand where it stood once it is taken up again", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app } = shop;
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    await tell(app, first, { type: "CancelStream" });
    await tell(app, second, { type: "CancelStream" });
    await shop.goOn();
    expect(await readStanding(app)).toMatchObject({ stage: "gathering", standing: [] });
  });

  it.each([
    { moment: "is put on it", order: 1 },
    { moment: "has its gates run on it", order: 2 },
    { moment: "is about to stand on it", order: 3 },
  ])(
    "lets go of the next one, charged with nothing, when it is stopped as that one $moment",
    async ({ order }) => {
      const shop = await letStreamsEnterTogether({
        streams: [first, second],
        policy: ONE_TRY_OF_EACH_GATE,
      });
      const { app } = shop;
      const { putOwnCommitsOnTopOf } = app.world;
      let orders = 0;
      app.world.putOwnCommitsOnTopOf = async (...given) => {
        const outcome = await putOwnCommitsOnTopOf(...given);
        orders += given[1] === second ? 1 : 0;
        if (given[1] === second && orders === order) {
          expect((await tell(app, first, { type: "CancelStream" })).kind).toBe("accepted");
          refuseRoundsOfSecond(app, order === 2 ? 1 : 0);
        }
        return outcome;
      };
      await shop.goOn();
      await shop.goOn();
      await expectSecondEnteredAlone(shop);
    },
  );

  it("has no clash counted for the one that clashed with it just then", async () => {
    const shop = await letStreamsEnterTogether({
      streams: [first, second],
      changeSharedFile: [first, second],
    });
    const { app } = shop;
    const { putOwnCommitsOnTopOf } = app.world;
    app.world.putOwnCommitsOnTopOf = async (...given) => {
      const outcome = await putOwnCommitsOnTopOf(...given);
      if (outcome.kind === "conflict") await tell(app, first, { type: "CancelStream" });
      return outcome;
    };
    await shop.goOn();
    await shop.goOn();
    await expectSecondEnteredAlone(shop);
  });
});
