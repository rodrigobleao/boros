import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { streamsOf } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { keepByHand, noteIntegrationsThatFail, readKnown } from "../../testing/batches-kept.ts";
import { handClock } from "../../testing/clocks.ts";
import { cancel } from "../../testing/entering-batch.ts";
import {
  type EntriesWatched,
  listOrderOfEntry,
  nameStreams,
  openShopBehindOne,
} from "../../testing/entries-watched.ts";
import { PROJECT_WITH_ENTRY_GATE } from "../../testing/entry-gates.ts";
import { first, REFUSED_FOR_CERTAIN, second, third } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { letEnterTogether } from "../../testing/projects.ts";
import { oneStep, plan, statusOf } from "../../testing/requests.ts";
import { BLOG, ofBlog, planInProject, withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { positionsInEntryLine } from "../entry-line.ts";

const THREE = [first, second, third];
const PASSED = { kind: "passed" } as const;
const otherOfBlog = StreamIdSchema.parse("other-stream-of-the-blog");

async function positionsIn(app: TestApplication, project = PROJECT_WITH_ENTRY_GATE) {
  return Object.fromEntries(await positionsInEntryLine(app, await streamsOf(app, project)));
}

type Positions = Awaited<ReturnType<typeof positionsIn>>;

function readAtEachRemoteRound(
  app: TestApplication,
  watched: EntriesWatched,
  answer: (holds: readonly StreamId[]) => ReturnType<EntriesWatched["onRemote"]> = () => PASSED,
): { readonly holds: readonly StreamId[]; readonly positions: Positions }[] {
  const readings: { holds: readonly StreamId[]; positions: Positions }[] = [];
  watched.onRemote = async (holds) => {
    const outcome = await answer(holds);
    readings.push({ holds, positions: await positionsIn(app) });
    return outcome;
  };
  return readings;
}

describe("the streams that the positions in the line to the trunk say enter together", () => {
  it("are those that stand while the batch is gathered, and not the one being put on them or one behind it", async () => {
    const { app, watched, startBoros, goOn } = await openShopBehindOne(nameStreams(4), 4);
    watched.onGate = (gate, _holds, stream) => {
      if (gate === "tests" && stream === third) throw new Error("The disk was away.");
      return PASSED;
    };
    await goOn();
    expect((await readKnown(app))?.batch.stage).toBe("gathering");
    const gathered = {
      "stream-1": { position: 1, streamsInLine: 4, entersWith: ["stream-2"] },
      "stream-2": { position: 2, streamsInLine: 4, entersWith: ["stream-1"] },
      "stream-3": { position: 3, streamsInLine: 4 },
      "stream-4": { position: 4, streamsInLine: 4 },
    };
    expect(await positionsIn(app)).toEqual(gathered);
    expect(await positionsIn(startBoros("next", 4))).toEqual(gathered);
  });

  it("are nobody while only the first stands", async () => {
    const { app, watched, goOn } = await openShopBehindOne([first, second], 2);
    watched.onGate = (gate, _holds, stream) => {
      if (gate === "tests" && stream === second) throw new Error("The disk was away.");
      return PASSED;
    };
    await goOn();
    expect((await readKnown(app))?.batch.standing.map(({ stream }) => stream)).toEqual([first]);
    expect(await positionsIn(app)).toEqual({
      "stream-1": { position: 1, streamsInLine: 2 },
      "stream-2": { position: 2, streamsInLine: 2 },
    });
  });

  it("are all of the batch whose round is asked, in the order of the line, and not the one that waits behind it", async () => {
    const { app, watched, goOn } = await openShopBehindOne(nameStreams(4), 3);
    const readings = readAtEachRemoteRound(app, watched);
    await goOn();
    expect(readings).toEqual([
      {
        holds: THREE,
        positions: {
          "stream-1": { position: 1, streamsInLine: 4, entersWith: ["stream-2", "stream-3"] },
          "stream-2": { position: 2, streamsInLine: 4, entersWith: ["stream-1", "stream-3"] },
          "stream-3": { position: 3, streamsInLine: 4, entersWith: ["stream-1", "stream-2"] },
          "stream-4": { position: 4, streamsInLine: 4 },
        },
      },
      { holds: ["stream-4"], positions: { "stream-4": { position: 1, streamsInLine: 1 } } },
    ]);
    expect(await positionsIn(app)).toEqual({});
  });

  it("are still all that the trunk moved for once the first of them is merged, also for the next boros", async () => {
    const { app, startBoros, goOn } = await openShopBehindOne(THREE, 3);
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = (...order) => {
      if (order[1] === second) throw new Error("The disk was away.");
      return integrate(...order);
    };
    await goOn();
    expect((await statusOf(app, first)).status).toBe("merged");
    expect((await readKnown(app))?.batch.stage).toBe("entering");
    const entering = {
      "stream-2": { position: 1, streamsInLine: 2, entersWith: ["stream-1", "stream-3"] },
      "stream-3": { position: 2, streamsInLine: 2, entersWith: ["stream-1", "stream-2"] },
    };
    expect(await positionsIn(app)).toEqual(entering);
    expect(await positionsIn(startBoros("next", 3))).toEqual(entering);
  });

  it("are nobody after a refusal, while those of the batch enter one at a time", async () => {
    const { app, watched, goOn } = await openShopBehindOne(THREE, 3);
    const readings = readAtEachRemoteRound(app, watched, (holds) =>
      holds.length === THREE.length ? REFUSED_FOR_CERTAIN : PASSED,
    );
    await goOn();
    expect(readings.slice(1)).toEqual([
      {
        holds: [first],
        positions: {
          "stream-1": { position: 1, streamsInLine: 3 },
          "stream-2": { position: 2, streamsInLine: 3 },
          "stream-3": { position: 3, streamsInLine: 3 },
        },
      },
      {
        holds: [second],
        positions: {
          "stream-2": { position: 1, streamsInLine: 2 },
          "stream-3": { position: 2, streamsInLine: 2 },
        },
      },
      { holds: [third], positions: { "stream-3": { position: 1, streamsInLine: 1 } } },
    ]);
  });

  it("are nobody from the moment one of them is cancelled, and then the others once they stand again", async () => {
    const { app, watched, goOn } = await openShopBehindOne(THREE, 3);
    const readings = readAtEachRemoteRound(app, watched, async (holds) => {
      if (holds.includes(second)) expect((await cancel(app, second)).kind).toBe("accepted");
      return PASSED;
    });
    await goOn();
    expect(readings).toEqual([
      {
        holds: THREE,
        positions: {
          "stream-3": { position: 1, streamsInLine: 2 },
          "stream-1": { position: 2, streamsInLine: 2 },
        },
      },
      {
        holds: [first, third],
        positions: {
          "stream-1": { position: 1, streamsInLine: 2, entersWith: ["stream-3"] },
          "stream-3": { position: 2, streamsInLine: 2, entersWith: ["stream-1"] },
        },
      },
    ]);
  });

  it("leave out one that left the batch and is in the line again", async () => {
    const app = testApplication({ clock: handClock(), policy: letEnterTogether(3) });
    noteIntegrationsThatFail(app);
    for (const id of THREE) await plan(app, id, oneStep);
    await runUntilIdle(app);
    await keepByHand(app, { stage: "closed", standing: [first, third], left: [second] });
    expect(await positionsIn(app, TEST_PROJECT)).toEqual({
      "stream-1": { position: 1, streamsInLine: 3, entersWith: ["stream-3"] },
      "stream-3": { position: 2, streamsInLine: 3, entersWith: ["stream-1"] },
      "stream-2": { position: 3, streamsInLine: 3 },
    });
  });

  it("are never one of another project, when two projects have a batch each", async () => {
    const fourPlaces = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 4 });
    const policy = letEnterTogether(2, fourPlaces);
    const app = withBlogBesideShop(testApplication({ clock: handClock(), policy }));
    noteIntegrationsThatFail(app);
    for (const id of [first, second]) await plan(app, id, oneStep);
    for (const id of [ofBlog, otherOfBlog]) await planInProject(app, BLOG, id);
    await runUntilIdle(app);
    await keepByHand(app, { stage: "closed", standing: [first, second] });
    await keepByHand(app, { stage: "closed", standing: [otherOfBlog, ofBlog] }, BLOG);

    const both = [...(await streamsOf(app, TEST_PROJECT)), ...(await streamsOf(app, BLOG))];
    expect(Object.fromEntries(await positionsInEntryLine(app, both))).toEqual({
      "stream-1": { position: 1, streamsInLine: 2, entersWith: ["stream-2"] },
      "stream-2": { position: 2, streamsInLine: 2, entersWith: ["stream-1"] },
      "other-stream-of-the-blog": {
        position: 1,
        streamsInLine: 2,
        entersWith: ["stream-of-the-blog"],
      },
      "stream-of-the-blog": {
        position: 2,
        streamsInLine: 2,
        entersWith: ["other-stream-of-the-blog"],
      },
    });
  });

  it("are nobody at any round when the policy lets one enter at a time", async () => {
    const { app, watched, goOn } = await openShopBehindOne([first, second], 1);
    const readings = readAtEachRemoteRound(app, watched);
    await goOn();
    expect(readings.slice(-2)).toEqual([
      {
        holds: [first],
        positions: {
          "stream-1": { position: 1, streamsInLine: 2 },
          "stream-2": { position: 2, streamsInLine: 2 },
        },
      },
      { holds: [second], positions: { "stream-2": { position: 1, streamsInLine: 1 } } },
    ]);
    expect((await listOrderOfEntry(app)).slice(-2)).toEqual([first, second]);
  });
});
