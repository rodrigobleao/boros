import type { GateOutcome, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { runUntilIdle } from "../../service/run.ts";
import { readKnown } from "../../testing/batches-kept.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import {
  entriesInOrder,
  first,
  kindsInLogOf,
  REFUSED_FOR_CERTAIN,
  second,
  third,
} from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { type JudgedShop, landBeforeReadingOfTrunk, letBatchBeJudged } from "../../testing/judged-batch.ts";
import { ONE_TRY_OF_EACH_GATE, readStanding, THREE } from "../../testing/put-in-batch.ts";
import { fromOwner, statusOf, tell, until } from "../../testing/requests.ts";

const PAIR: readonly StreamId[] = [first, second];
const REMOTE = { asked: "remote", holds: PAIR } as const;
const UNHELD = { asked: "unheld gates", holds: PAIR } as const;

async function expectNobodyCharged(app: TestApplication, streams: readonly StreamId[]): Promise<void> {
  for (const id of streams) {
    const kinds = await kindsInLogOf(app, id);
    for (const charge of ["GatesFailed", "GatesAskedAgain", "StepRetryGranted"])
      expect(kinds).not.toContain(charge);
  }
}

describe("a batch under which the trunk moved from outside", () => {
  it.each([
    { moment: "the remote is asked", reading: 1, judgements: [REMOTE, UNHELD] },
    { moment: "the unheld gates start", reading: 3, judgements: [REMOTE, REMOTE, UNHELD] },
    { moment: "the pass is taken", reading: 4, judgements: [REMOTE, UNHELD, REMOTE, UNHELD] },
  ])(
    "is made again on the new one, and charges nobody, when it moved right before $moment",
    async ({ reading, judgements }) => {
      const shop = await letBatchBeJudged(PAIR, { policy: ONE_TRY_OF_EACH_GATE });
      const { app } = shop;
      const { memory } = app.world;
      landBeforeReadingOfTrunk(app, reading);
      await shop.goOn();

      expect(shop.judgements).toEqual(judgements);
      expect(memory.trunkFile("notes.txt")).toBeDefined();
      const { stage, standing } = await readStanding(app);
      expect({ stage, standing: standing.toSorted() }).toEqual({ stage: "entering", standing: PAIR });
      const last = standing.at(-1);
      if (last === undefined) throw new Error("Nobody stands.");
      expect(memory.repository.isAncestor(app.world.trunk, memory.headOf(last))).toBe(true);
      expect((await readKnown(app))?.nextMayHave).toBeUndefined();
      await expectNobodyCharged(app, PAIR);
      expect(entriesInOrder(app)).toEqual([]);
    },
  );
});

async function parkByLostEffect(app: TestApplication, stream: StreamId): Promise<void> {
  await app.store.transaction(async (tx) => {
    const pending = (await tx.pendingEffects()).find((each) => each.stream === stream);
    if (pending === undefined || !("ask" in pending.effect)) throw new Error(`${stream} asks for nothing.`);
    const { ask } = pending.effect;
    const failure = { type: "ReportEffectFailure", ask, why: "The disk was away." } as const;
    await handleCommand(app, tx, fromOwner(`lost-${stream}`), stream, failure);
    await tx.completeEffect(pending.id);
  });
}

const cancel = (app: TestApplication, stream: StreamId) => tell(app, stream, { type: "CancelStream" });

async function actDuringRoundAtRemote(shop: JudgedShop, act: () => Promise<unknown>): Promise<void> {
  const { app, checks, judgedBefore } = shop;
  checks.holdNext(1);
  shop.letPauseEnd();
  const working = runUntilIdle(app);
  await until(() => checks.judged.length === judgedBefore + 1);
  await act();
  checks.letGo();
  await working;
}

const ANSWERS: { readonly answer: string; readonly outcome: GateOutcome }[] = [
  { answer: "passes", outcome: { kind: "passed" } },
  { answer: "refuses", outcome: REFUSED_FOR_CERTAIN },
  { answer: "could not run", outcome: { kind: "could_not_run", gate: "verify", detail: "no machine" } },
];

describe("a batch of which one stream stops during the round at the remote", () => {
  it.each(
    ANSWERS.flatMap((each) => [
      { ...each, how: "parked", stop: parkByLostEffect },
      { ...each, how: "cancelled", stop: cancel },
    ]),
  )(
    "is undone, and the answer that comes for it later changes nothing, when one is $how and the round $answer",
    async ({ outcome, stop }) => {
      const shop = await letBatchBeJudged(
        THREE,
        { project: PROJECT_CHECKED_ONCE_WHOLE },
        { remote: (holds) => (holds.includes(first) ? outcome : { kind: "passed" }) },
      );
      const { app, judgements } = shop;
      const before = await kindsInLogOf(app, third);
      await actDuringRoundAtRemote(shop, () => stop(app, first));

      expect((await statusOf(app, first)).status).toBe("parked");
      expect(judgements).toEqual([
        { asked: "remote", holds: THREE },
        { asked: "remote", holds: [second, third] },
      ]);
      expect(await readStanding(app)).toMatchObject({ stage: "entering", standing: [second, third] });
      const putTwice = ["StreamRebased", "ChecksAwaited", "StreamRebased", "ChecksAwaited"];
      expect(await kindsInLogOf(app, third)).toEqual([...before, ...putTwice, "GatesPassed"]);
      const known = await readKnown(app);
      expect({ nextMayHave: known?.nextMayHave, alone: known?.alone }).toEqual({ alone: [] });
      await expectNobodyCharged(app, [second, third]);
    },
  );

  it("lets the others go on without the last when that is the one that was cancelled", async () => {
    const shop = await letBatchBeJudged(PAIR);
    const { app } = shop;
    await actDuringRoundAtRemote(shop, () => cancel(app, second));
    await shop.goOn();
    expect((await statusOf(app, second)).status).toBe("parked");
    expect(entriesInOrder(app)).toEqual([first]);
    expect(app.world.memory.trunkFile(`src/${second}.ts`)).toBeUndefined();
    await expectNobodyCharged(app, [first]);
  });
});
