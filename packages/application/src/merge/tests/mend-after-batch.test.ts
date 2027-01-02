import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { keepStanding, noteTakingsBack, readKnown } from "../../testing/batches-kept.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { entriesInOrder, first, second } from "../../testing/entry-line.ts";
import { FakeWorld, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { letEnterTogether } from "../../testing/projects.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";

const FILE_OF_FIRST = `src/${first}.ts`;
const FILE_OF_SECOND = `src/${second}.ts`;

async function letSecondClashOnFirst() {
  const [store, world, clock] = [new MemoryStore(), new FakeWorld(), handClock()];
  const policy = letEnterTogether(2);
  const startBoros = (ids: string) =>
    testApplication({ store, world, clock, ids: sequentialIds(ids), policy });
  const app = startBoros("before");
  const integrate = world.integrate.bind(world);
  const trunkAnswers = { first: false };
  world.integrate = async (project, stream, verified) => {
    if (stream === first && !trunkAnswers.first) throw new Error("The remote did not answer.");
    return integrate(project, stream, verified);
  };
  const { putOwnCommitsOnTopOf } = world;
  world.putOwnCommitsOnTopOf = async (...order) => {
    const outcome = await putOwnCommitsOnTopOf(...order);
    const [, , , place] = order;
    if (place.kind === "trunk") return outcome;
    expect(outcome.kind).toBe("rebased");
    return { kind: "conflict" };
  };
  const oneAtTime = { ...app, policy: letEnterTogether(1) };
  for (const id of [first, second]) await plan(oneAtTime, id, oneStep);
  await runUntilIdle(oneAtTime);
  const ownHeadOfSecond = world.memory.headOf(second);
  await keepStanding(app, [first]);
  clock.advance(1);
  await runUntilIdle(app);
  const held = await historyOf(app, second);
  expect((await statusOf(app, second)).status).toBe("ready");
  const standsOnFirst = world.memory.headOf(second);
  expect(standsOnFirst).not.toBe(ownHeadOfSecond);
  return { app, startBoros, clock, held, ownHeadOfSecond, standsOnFirst, trunkAnswers };
}

type Clashed = Awaited<ReturnType<typeof letSecondClashOnFirst>>;

async function cancelFirst({ app }: Clashed): Promise<void> {
  await app.store.transaction(async (tx) => {
    for (const { id, stream } of await tx.pendingEffects()) if (stream === first) await tx.postponeEffect(id);
  });
  expect((await tell(app, first, { type: "CancelStream" })).kind).toBe("accepted");
}

async function letFirstEnter({ app, clock, trunkAnswers }: Clashed): Promise<void> {
  trunkAnswers.first = true;
  clock.advance(60 * 60_000);
  await runUntilIdle(app);
}

describe("a stream that clashed on top of another of the batch", () => {
  it("stays as it was while that batch is under way, however often the work looks", async () => {
    const { app, held, standsOnFirst } = await letSecondClashOnFirst();
    const takenBack = noteTakingsBack(app);
    await runUntilIdle(app);
    expect(await historyOf(app, second)).toEqual(held);
    expect(app.world.memory.headOf(second)).toBe(standsOnFirst);
    expect(takenBack).toEqual([]);
  });

  it("is mended on its own commits and enters with nothing of the other, when the other never entered", async () => {
    const clashed = await letSecondClashOnFirst();
    const { app } = clashed;
    const takenBack = noteTakingsBack(app);
    await cancelFirst(clashed);
    await runUntilIdle(app);

    expect((await statusOf(app, second)).status).toBe("merged");
    expect(app.world.memory.trunkFile(FILE_OF_SECOND)).toBeDefined();
    expect(app.world.memory.trunkFile(FILE_OF_FIRST)).toBeUndefined();
    expect(takenBack).toEqual([second]);
    expect((await readKnown(app))?.batch.putOnAnother).toEqual([]);
  });

  it("is mended on top of the other once that one entered, and enters after it", async () => {
    const clashed = await letSecondClashOnFirst();
    const { app } = clashed;
    const takenBack = noteTakingsBack(app);
    await letFirstEnter(clashed);

    expect(entriesInOrder(app)).toEqual([first, second]);
    expect(app.world.memory.trunkFile(FILE_OF_FIRST)).toBeDefined();
    expect(app.world.memory.trunkFile(FILE_OF_SECOND)).toBeDefined();
    expect(takenBack).toEqual([second]);
    expect((await readKnown(app))?.batch.putOnAnother).toEqual([]);
  });

  it("is cancelled at once meanwhile and told, on its own commits, and starts nothing when it is taken up again", async () => {
    const clashed = await letSecondClashOnFirst();
    const { app, ownHeadOfSecond } = clashed;
    const { world } = app;
    const runs = world.requests.length;
    await tell(app, second, { type: "CancelStream" });
    expect((await statusOf(app, second)).status).toBe("parked");
    await runUntilIdle(app);
    expect(world.notices.map(({ stream }) => stream)).toEqual([second]);
    expect(world.memory.headOf(second)).toBe(ownHeadOfSecond);
    expect(await readKnown(app)).toMatchObject({ batch: { standing: [{ stream: first }], left: [second] } });

    await tell(app, second, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, second)).status).toBe("ready");
    expect(world.requests).toHaveLength(runs);
    await letFirstEnter(clashed);
    expect(entriesInOrder(app)).toEqual([first, second]);
  });
});

const TAKEN_BACK = 1;
const NOTICE_OF_THE_CANCEL = 1;
const CALLS = NOTICE_OF_THE_CANCEL + TAKEN_BACK + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

describe("the process dying at any call once the stream under one that clashed was cancelled", () => {
  async function clashAndCancelFirst() {
    const clashed = await letSecondClashOnFirst();
    await cancelFirst(clashed);
    return clashed;
  }

  it("dies at every call that the work makes: none is left out", async () => {
    const { startBoros } = await clashAndCancelFirst();
    expect(await callsIn(startBoros("first"), runUntilIdle)).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: it is struck from the record only when it was taken back, and enters alone",
    async (death) => {
      const { app, startBoros, ownHeadOfSecond, standsOnFirst } = await clashAndCancelFirst();
      const { world } = app;
      const takenBack = noteTakingsBack(app);
      const dying = mortal(startBoros("first"), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();
      const isStruck = (await readKnown(app))?.batch.putOnAnother.length === 0;
      if (isStruck) expect(takenBack).toEqual([second]);
      if (takenBack.length === 0) expect(world.memory.headOf(second)).toBe(standsOnFirst);
      else if (!isStruck) expect(world.memory.headOf(second)).toBe(ownHeadOfSecond);

      await runUntilIdle(startBoros("second"));
      expect(takenBack).toHaveLength(isStruck || takenBack.length === 1 ? takenBack.length : 2);
      expect((await readKnown(app))?.batch.putOnAnother).toEqual([]);
      expect((await statusOf(app, second)).status).toBe("merged");
      expect(world.memory.trunkFile(FILE_OF_FIRST)).toBeUndefined();
    },
  );
});
