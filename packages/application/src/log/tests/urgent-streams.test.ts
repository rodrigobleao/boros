import { StreamCommandSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { replaceNameInAfterOf } from "../../testing/after.ts";
import {
  askOneStepAfter,
  carryingAtMost,
  firstPart,
  INTENT,
  secondPart,
  shop,
  storeWithTransactions,
  thirdPart,
  threeSteps,
} from "../../testing/divided.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { fromOwner, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { sayUrgency } from "../../testing/urgency.ts";
import { handleCommand } from "../handle-command.ts";
import { logOf } from "../log.ts";
import { type LogOfStream, readEachLogOnce, readUrgentStreams } from "../named-streams.ts";
import { readOpenStreams } from "../open-streams.ts";

const [one, two, three, beside] = [
  StreamIdSchema.parse("one"),
  StreamIdSchema.parse("two"),
  StreamIdSchema.parse("three"),
  StreamIdSchema.parse("beside"),
];

function urgentIn(app: TestApplication): Promise<StreamId[]> {
  return app.store.transaction(async (tx) => {
    const open = await readOpenStreams(tx);
    return [...(await readUrgentStreams(tx, open, readEachLogOnce(tx, open)))].toSorted();
  });
}

async function expectAccepted(result: Promise<{ readonly kind: string }>): Promise<void> {
  expect((await result).kind).toBe("accepted");
}

async function chainOfThree(): Promise<TestApplication> {
  const app = testApplication({});
  await plan(app, beside, oneStep);
  await plan(app, one, oneStep);
  await askOneStepAfter(app, two, [one]);
  await askOneStepAfter(app, three, [two]);
  return app;
}

describe("the streams that are urgent, read from the logs", () => {
  it("are what an urgent stream waits for, however far back, until the word is taken back", async () => {
    const app = await chainOfThree();
    expect(await urgentIn(app)).toEqual([]);
    await expectAccepted(sayUrgency(app, three, true));
    expect(await urgentIn(app)).toEqual([one, three, two]);
    await expectAccepted(sayUrgency(app, three, false));
    expect(await urgentIn(app)).toEqual([]);
  });

  it("are the new name in place of one that was replaced", async () => {
    const app = await chainOfThree();
    await expectAccepted(sayUrgency(app, two, true));
    expect(await urgentIn(app)).toEqual([one, two]);
    await expectAccepted(replaceNameInAfterOf(app, two, one, beside));
    expect(await urgentIn(app)).toEqual([beside, two]);
  });

  it("are not what an urgent stream came after once that one started", async () => {
    const app = await chainOfThree();
    await expectAccepted(sayUrgency(app, two, true));
    const start = StreamCommandSchema.parse({ type: "StartWork", held: [] });
    await expectAccepted(
      app.store.transaction((tx) => handleCommand(app, tx, fromOwner("start-two"), two, start)),
    );
    expect((await statusOf(app, two)).status).toBe("running");
    expect(await urgentIn(app)).toEqual([two]);
  });

  it("are not what a cancelled one came after, and are again once it is taken up again", async () => {
    const app = await chainOfThree();
    await expectAccepted(sayUrgency(app, two, true));
    await expectAccepted(tell(app, two, { type: "CancelStream" }));
    expect(await urgentIn(app)).toEqual([]);
    await expectAccepted(tell(app, two, { type: "ResumeStream" }));
    expect(await urgentIn(app)).toEqual([one, two]);
  });
});

async function shopDivided(isUrgentWhenAsked: boolean, store = new MemoryStore()): Promise<TestApplication> {
  const app = testApplication({ policy: carryingAtMost(1), store });
  await plan(app, one, oneStep);
  const command = StreamCommandSchema.parse({
    ...{ type: "PlanStream", intent: INTENT, plan: threeSteps, after: [one] },
    urgent: isUrgentWhenAsked || undefined,
  });
  await expectAccepted(
    app.store.transaction((tx) => handleCommand(app, tx, fromOwner("ask-shop"), shop, command)),
  );
  expect((await statusOf(app, shop)).status).toBe("divided");
  expect(await app.store.transaction((tx) => tx.openStreams())).not.toContain(shop);
  return app;
}

describe("the parts of a divided stream, which is not among the open ones", () => {
  it.each([
    { when: "before", isUrgentWhenAsked: true },
    { when: "after", isUrgentWhenAsked: false },
  ])("are urgent when it was said $when the division, and not once it is taken back", async (row) => {
    const app = await shopDivided(row.isUrgentWhenAsked);
    if (!row.isUrgentWhenAsked) {
      expect(await urgentIn(app)).toEqual([]);
      await expectAccepted(sayUrgency(app, shop, true));
    }
    expect(await urgentIn(app)).toEqual([one, shop, firstPart, secondPart, thirdPart]);
    await expectAccepted(sayUrgency(app, shop, false));
    expect(await urgentIn(app)).toEqual([]);
  });

  it("are urgent while an urgent stream waits for the divided one by its name", async () => {
    const app = await shopDivided(false);
    await askOneStepAfter(app, two, [shop]);
    await expectAccepted(sayUrgency(app, two, true));
    expect(await urgentIn(app)).toEqual([one, shop, firstPart, secondPart, thirdPart, two]);
  });
});

describe("the logs that are read to find the urgent streams", () => {
  it("are none, and the store is asked nothing, when the divided stream is given with its parts", async () => {
    const app = await shopDivided(true);
    const asked: StreamId[] = [];
    const urgent = await app.store.transaction(async (tx) => {
      const given: LogOfStream[] = [];
      for (const id of await tx.streams()) given.push({ id, ...(await logOf(tx, id)) });
      const wasUrgencyEverSaid = (id: StreamId) => {
        asked.push(id);
        return tx.wasUrgencyEverSaid(id);
      };
      const eventsOf = (id: StreamId) => {
        asked.push(id);
        return tx.eventsOf(id);
      };
      return readUrgentStreams({ wasUrgencyEverSaid }, given, readEachLogOnce({ eventsOf }));
    });
    expect(urgent).toEqual(new Set([shop, firstPart, secondPart, thirdPart, one]));
    expect(asked).toEqual([]);
  });

  it("are none beside the open ones when nothing is urgent, and that of the divided one, once, when it is", async () => {
    const store = new MemoryStore();
    const app = await shopDivided(false, store);
    const logsRead: StreamId[] = [];
    const watched = {
      ...app,
      store: storeWithTransactions(store, (tx) => ({
        ...tx,
        eventsOf: (id) => {
          logsRead.push(id);
          return tx.eventsOf(id);
        },
      })),
    };
    const open = [one, firstPart, secondPart, thirdPart];
    await urgentIn(watched);
    expect(logsRead.splice(0)).toEqual(open);

    await expectAccepted(sayUrgency(app, shop, true));
    await urgentIn(watched);
    expect(logsRead.splice(0)).toEqual([...open, shop]);

    await expectAccepted(sayUrgency(app, shop, false));
    await askOneStepAfter(app, two, [shop]);
    await askOneStepAfter(app, three, [shop]);
    for (const id of [two, three]) await expectAccepted(sayUrgency(app, id, true));
    await urgentIn(watched);
    expect(logsRead).toEqual([...open, two, three, shop]);
  });
});
