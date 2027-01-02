import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { keepByHand, readKnown } from "../../testing/batches-kept.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { ask, carryingAtMost, shop as divided, firstPart, threeSteps } from "../../testing/divided.ts";
import { first, further, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import { TEST_PROJECT, type TestApplication } from "../../testing/fakes.ts";
import { letEnterTogether } from "../../testing/projects.ts";
import {
  countRoundsOf,
  filesOfStreams,
  keepTrunkFromBeingRead,
  leaveStreamsInLine,
  letStreamsEnterTogether,
  ONE_TRY_OF_EACH_GATE,
  readFilesOf,
  readStanding,
  refuseRoundsOfSecond,
  THREE,
} from "../../testing/put-in-batch.ts";
import { historyOf, oneStep, plan, statusOf } from "../../testing/requests.ts";
import { sayUrgency } from "../../testing/urgency.ts";

async function readPending(app: TestApplication): Promise<string[]> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.map(({ stream, effect }) => `${stream} ${effect.kind}`).toSorted();
}

describe("the streams of a batch that gathers", () => {
  it.each([
    {
      where: "with checks at the remote",
      project: PROJECT_CHECKED_ONCE_WHOLE,
      waitsFor: "AwaitChecks",
    },
    { where: "without checks at the remote", project: TEST_PROJECT, waitsFor: "Integrate" },
  ])(
    "are put one on the other in the order of the line, an urgent one before its elder, in a project $where",
    async ({ project, waitsFor }) => {
      const shop = await letStreamsEnterTogether({ project, urgent: third });
      const { app, checks, putOn, putWhole } = shop;
      const { memory } = app.world;
      const [judged, trunk, logOfFirst] = [
        checks.judged.length,
        app.world.trunk,
        await historyOf(app, first),
      ];
      const kindsBefore = await kindsInLogOf(app, third);
      keepTrunkFromBeingRead(app);
      await shop.goOn();

      expect(await readStanding(app)).toEqual({
        stage: "closed",
        standing: [first, third, second],
        left: [],
        putOnAnother: [third, second],
      });
      expect((await readKnown(app))?.batch.standing.map(({ head }) => head)).toEqual(
        [first, third, second].map(memory.headOf),
      );
      expect(memory.repository.isAncestor(memory.headOf(first), memory.headOf(third))).toBe(true);
      expect(memory.repository.isAncestor(memory.headOf(third), memory.headOf(second))).toBe(true);
      expect(readFilesOf(app, first)).toEqual(filesOfStreams(first));
      expect(readFilesOf(app, third)).toEqual(filesOfStreams(first, third));
      expect(readFilesOf(app, second)).toEqual(filesOfStreams(first, second, third));

      const passedThere = waitsFor === "AwaitChecks" ? "ChecksAwaited" : "GatesPassed";
      expect(await kindsInLogOf(app, third)).toEqual([...kindsBefore, "StreamRebased", passedThere]);
      expect(await historyOf(app, first)).toEqual(logOfFirst);
      expect(await readPending(app)).toEqual([
        `${first} Integrate`,
        `${second} ${waitsFor}`,
        `${third} ${waitsFor}`,
      ]);
      expect(THREE.map((id) => countRoundsOf(app, id))).toEqual([1, 2, 2]);
      expect(putOn.at(0)).toEqual([first, "trunk"]);
      expect(putWhole).toEqual([]);
      expect(checks.judged).toHaveLength(judged);
      expect(app.world.trunk).toBe(trunk);

      const orders = putOn.length;
      await plan(app, further, oneStep);
      await shop.goOn();
      expect(putOn).toHaveLength(orders);
      expect((await readStanding(app)).standing).toEqual([first, third, second]);
      expect((await statusOf(app, further)).status).toBe("integrating");
    },
  );

  it("have their place looked at right before their gates start and before they are said to stand", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app, putOn } = shop;
    const ordersAtRounds: number[] = [];
    app.world.onGate = () => {
      ordersAtRounds.push(putOn.length);
      return { kind: "passed" };
    };
    await shop.goOn();
    const headOfFirst = app.world.memory.headOf(first);
    expect(putOn).toEqual([
      [first, "trunk"],
      [second, headOfFirst],
      [second, headOfFirst],
      [second, headOfFirst],
    ]);
    expect(ordersAtRounds).toEqual([3]);
  });

  it("have a part of a divided one before its elders when that one was said to be urgent once divided", async () => {
    const policy = letEnterTogether(3, carryingAtMost(1));
    const shop = await leaveStreamsInLine({ streams: [first, second], project: TEST_PROJECT, policy });
    const { app } = shop;
    await ask(app, divided, { steps: threeSteps.slice(0, 2) });
    await runUntilIdle(app);
    expect((await statusOf(app, firstPart)).status).toBe("integrating");
    expect((await sayUrgency(app, divided, true)).kind).toBe("accepted");
    await keepByHand(app, {});
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    expect((await readStanding(app)).standing).toEqual([first, firstPart, second]);
  });

  it("are no more than the record lets in", async () => {
    const shop = await leaveStreamsInLine({ policy: letEnterTogether(3) });
    await keepByHand(shop.app, { nextMayHave: 2 });
    keepTrunkFromBeingRead(shop.app);
    await shop.goOn();
    expect(await readStanding(shop.app)).toMatchObject({ stage: "closed", standing: [first, second] });
    expect(shop.putOn.map(([stream]) => stream)).not.toContain(third);
  });

  it("close the batch in the transaction that says the last of them stands, so nobody who joins then follows it", async () => {
    const shop = await letStreamsEnterTogether();
    const { app } = shop;
    const { store } = app;
    const stages: string[] = [];
    const transaction: TestApplication["store"]["transaction"] = async (work) => {
      const answer = await store.transaction(work);
      const { stage, standing } = await readStanding(app);
      if (standing.length === THREE.length) stages.push(stage);
      return answer;
    };
    keepTrunkFromBeingRead(app);
    await shop.goOn({ ...app, store: { transaction, close: () => store.close() } });
    expect(stages.length).toBeGreaterThan(0);
    expect(new Set(stages)).toEqual(new Set(["closed"]));
  });

  it("are known to be put on another before the order is given", async () => {
    const shop = await letStreamsEnterTogether();
    const { app } = shop;
    const { putOwnCommitsOnTopOf } = app.world;
    const marked: [StreamId, boolean | undefined][] = [];
    app.world.putOwnCommitsOnTopOf = async (...order) => {
      const [, stream] = order;
      marked.push([stream, (await readKnown(app))?.batch.putOnAnother.includes(stream)]);
      return putOwnCommitsOnTopOf(...order);
    };
    await shop.goOn();
    expect(new Map(marked)).toEqual(
      new Map([
        [first, false],
        [second, true],
        [third, true],
      ]),
    );
    expect(marked.filter(([stream, isMarked]) => stream !== first && !isMarked)).toEqual([]);
  });

  it("starts with the first put on a trunk that moved, and has its gates run there", async () => {
    const shop = await letStreamsEnterTogether({ streams: [first, second] });
    const { app } = shop;
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    expect(await readStanding(app)).toMatchObject({ stage: "closed", standing: [first, second] });
    expect((await kindsInLogOf(app, first)).slice(-2)).toEqual(["StreamRebased", "ChecksAwaited"]);
    expect(countRoundsOf(app, first)).toBe(2);
    expect(shop.putWhole).toEqual([]);
  });
});

describe("a stream that fails where it is put", () => {
  it("leaves the line when it clashes, as one that clashes with the trunk, and the next goes on the last that stands", async () => {
    const shop = await letStreamsEnterTogether({ changeSharedFile: [first, second] });
    const { app } = shop;
    const before = await kindsInLogOf(app, second);
    await shop.goOn();
    expect(await readStanding(app)).toEqual({
      stage: "entering",
      standing: [first, third],
      left: [second],
      putOnAnother: [second, third],
    });
    expect(await kindsInLogOf(app, second)).toEqual([...before, "StepRetryGranted"]);
    expect(await statusOf(app, second)).toMatchObject({
      status: "ready",
      attempt: 2,
      feedback: { kind: "conflict" },
    });
    expect(readFilesOf(app, third)).toEqual(filesOfStreams(first, third));
  });

  it("closes the batch when it clashes as the last of the line", async () => {
    const shop = await letStreamsEnterTogether({ changeSharedFile: [first, third] });
    await shop.goOn();
    expect(await readStanding(shop.app)).toMatchObject({
      stage: "entering",
      standing: [first, second],
      left: [third],
    });
  });

  it("leaves the line when its gates refuse it there for good, and the next stands without its work", async () => {
    const shop = await letStreamsEnterTogether({ policy: ONE_TRY_OF_EACH_GATE });
    const { app } = shop;
    const before = await kindsInLogOf(app, second);
    refuseRoundsOfSecond(app, 1);
    await shop.goOn();
    expect(await readStanding(app)).toMatchObject({
      stage: "entering",
      standing: [first, third],
      left: [second],
    });
    expect(await kindsInLogOf(app, second)).toEqual([
      ...before,
      "StreamRebased",
      "GatesFailed",
      "StepRetryGranted",
    ]);
    expect(await statusOf(app, second)).toMatchObject({
      status: "ready",
      attempt: 2,
      feedback: { kind: "broken_after_rebase", gate: "tests" },
    });
    expect(readFilesOf(app, third)).toEqual(filesOfStreams(first, third));
  });

  it("has its gates asked again there when the refusal does not count yet, and then stands", async () => {
    const shop = await letStreamsEnterTogether();
    const { app } = shop;
    const before = await kindsInLogOf(app, second);
    refuseRoundsOfSecond(app, 1);
    keepTrunkFromBeingRead(app);
    await shop.goOn();
    expect((await readStanding(app)).standing).toEqual([first, second, third]);
    expect(await kindsInLogOf(app, second)).toEqual([
      ...before,
      "StreamRebased",
      "GatesAskedAgain",
      "ChecksAwaited",
    ]);
    expect(await statusOf(app, second)).toMatchObject({ status: "reverifying", attempt: 1 });
  });

  it("is mended at once when it was refused on the trunk, while the next ones are put there", async () => {
    const shop = await letStreamsEnterTogether({ changeSharedFile: [first] });
    const { app } = shop;
    app.world.memory.repository.land("src/shared.ts", "of another\n");
    await shop.goOn();
    expect(app.world.requests.filter(({ workspace }) => workspace.stream === first)).toHaveLength(2);
    const { stage, standing, left } = await readStanding(app);
    expect({ stage, left }).toEqual({ stage: "entering", left: [] });
    expect(standing.slice(0, 2)).toEqual([second, third]);
  });
});
