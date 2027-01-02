import type { GateOutcome, KnownOfEntryBatch, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { keepByHand, readKnown } from "../../testing/batches-kept.ts";
import { entriesInOrder, first, REFUSED_FOR_CERTAIN, second, third } from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import type { FakeGate } from "../../testing/gate-rounds.ts";
import { fourth, letBatchBeJudged, readKindsOfEach } from "../../testing/judged-batch.ts";
import { ONE_TRY_OF_EACH_GATE, readStanding, THREE } from "../../testing/put-in-batch.ts";
import { statusOf } from "../../testing/requests.ts";

const NOT_FOR_CERTAIN: GateOutcome = { kind: "failed", gate: "static", detail: "expected 2, got 3" };
const UNHELD_REFUSAL: FakeGate = { kind: "refused", printed: "src/stream-2.ts:1: no sandbox held it" };

type SeenAtFirstEntry = {
  readonly known: KnownOfEntryBatch | undefined;
  readonly kinds: Record<StreamId, string[]>;
  readonly waitsFor: readonly string[];
  readonly askedOfTrunk: number;
};

function lookWhenFirstGoesOnAlone(app: TestApplication, streams: readonly StreamId[]): SeenAtFirstEntry[] {
  const seen: SeenAtFirstEntry[] = [];
  const integrate = app.world.integrate.bind(app.world);
  app.world.integrate = async (...order) => {
    const [{ organization, id: project }] = order;
    const origin = { organization, project };
    const { pending, checksOnTrunk } = await app.store.transaction(async (tx) => ({
      pending: await tx.pendingEffects(),
      checksOnTrunk: await tx.checksOnTrunkOf(origin),
    }));
    seen.push({
      known: await readKnown(app),
      kinds: await readKindsOfEach(app, streams),
      waitsFor: pending.map(({ stream, effect, retryAt }) =>
        [stream, effect.kind, retryAt === undefined ? "not begun" : "begun"].join(" "),
      ),
      askedOfTrunk: checksOnTrunk.length,
    });
    return integrate(...order);
  };
  return seen;
}

function refuseSecondTwice<Refusal, Pass>(refusal: Refusal, pass: Pass) {
  let left = 2;
  return (holds: readonly StreamId[]): Refusal | Pass => {
    if (!holds.includes(second) || left === 0) return pass;
    left -= 1;
    return refusal;
  };
}

const PASSED = { kind: "passed" } as const;

const REFUSALS = [
  {
    by: "the remote, for certain",
    answers: { remote: refuseSecondTwice(REFUSED_FOR_CERTAIN, PASSED) },
    lastWaitsFor: "AwaitChecks",
    lastOnLog: "ChecksAwaited",
    asksBefore: ["remote"],
  },
  {
    by: "the remote, not for certain",
    answers: { remote: refuseSecondTwice(NOT_FOR_CERTAIN, PASSED) },
    lastWaitsFor: "AwaitChecks",
    lastOnLog: "ChecksAwaited",
    asksBefore: ["remote"],
  },
  {
    by: "the unheld gates",
    answers: { unheld: refuseSecondTwice(UNHELD_REFUSAL, PASSED) },
    lastWaitsFor: "RunGates",
    lastOnLog: "EntryGatesAwaited",
    asksBefore: ["remote", "unheld gates"],
  },
];

describe("a batch that was refused", () => {
  it.each(REFUSALS)(
    "charges nobody, and sends back the guilty one alone once each is judged by itself, when it was refused by $by",
    async ({ answers, lastWaitsFor, lastOnLog, asksBefore }) => {
      const shop = await letBatchBeJudged(THREE, { policy: ONE_TRY_OF_EACH_GATE }, answers);
      const { app, judgements } = shop;
      const seen = lookWhenFirstGoesOnAlone(app, THREE);
      const before = await readKindsOfEach(app, THREE);
      await shop.goOn();

      const [atFirstEntry] = seen;
      if (atFirstEntry === undefined) throw new Error("Nobody went on alone.");
      const { known, kinds, waitsFor, askedOfTrunk } = atFirstEntry;
      expect(known).toMatchObject({ nextMayHave: 1, alone: THREE, batch: { standing: [{ stream: first }] } });
      expect(kinds[first]).toEqual(expect.arrayContaining(before[first] ?? []));
      expect(kinds[second]).toEqual([...(before[second] ?? []), "StreamRebased", "ChecksAwaited"]);
      expect(kinds[third]?.at(-1)).toBe(lastOnLog);
      for (const id of THREE) {
        expect(kinds[id]).not.toContain("GatesFailed");
        expect(kinds[id]).not.toContain("GatesAskedAgain");
      }
      expect(waitsFor.toSorted()).toEqual([
        `${first} Integrate begun`,
        `${second} AwaitChecks not begun`,
        `${third} ${lastWaitsFor} not begun`,
      ]);
      expect(askedOfTrunk).toBe(0);
      expect(judgements.slice(0, asksBefore.length)).toEqual(
        asksBefore.map((asked) => ({ asked, holds: THREE })),
      );

      expect(entriesInOrder(app)).toEqual([first, third, second]);
      const after = await readKindsOfEach(app, THREE);
      const refused = THREE.map((id) => after[id]?.filter((kind) => kind === "GatesFailed").length);
      expect(refused).toEqual([0, 1, 0]);
      const [ofFirst, ofThird] = [await statusOf(app, first), await statusOf(app, third)];
      expect([ofFirst.status, ofThird.status]).toEqual(["merged", "merged"]);
    },
  );

  it("lets no more enter together for one that was sent back when it was judged alone", async () => {
    let refusals = 1;
    const refuseFirstOnce = (holds: readonly StreamId[]) => {
      if (!holds.includes(first) || refusals === 0) return PASSED;
      refusals -= 1;
      return REFUSED_FOR_CERTAIN;
    };
    const answers = { remote: refuseFirstOnce };
    const shop = await letBatchBeJudged([first, second], { policy: ONE_TRY_OF_EACH_GATE }, answers);
    const { app } = shop;
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    const mayHaveWhenSecondEnters: (number | undefined)[] = [];
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = async (...order) => {
      if (order[1] === second) mayHaveWhenSecondEnters.push((await readKnown(app))?.nextMayHave);
      return integrate(...order);
    };
    await keepByHand(app, { nextMayHave: 1 });
    await shop.goOn();
    expect(entriesInOrder(app)).toEqual([second, first]);
    expect(new Set(mayHaveWhenSecondEnters)).toEqual(new Set([1]));
  });

  it("is followed by its streams one at a time, each from its own commits, and then by two that enter together", async () => {
    let refusals = 1;
    const shop = await letBatchBeJudged(
      [first, second, third, fourth],
      {},
      {
        remote: () => {
          refusals -= 1;
          return refusals === 0 ? REFUSED_FOR_CERTAIN : PASSED;
        },
      },
    );
    const { app, putOn, judgements } = shop;
    const trunks: string[] = [];
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = async (...order) => {
      const outcome = await integrate(...order);
      trunks.push(`${order[1]} ${outcome.kind}`);
      return outcome;
    };
    await keepByHand(app, { nextMayHave: 2 });
    await shop.goOn();

    expect(trunks).toEqual([`${first} merged`, `${second} merged`]);
    expect(putOn).toContainEqual([second, "trunk"]);
    expect(judgements.at(0)).toEqual({ asked: "remote", holds: [first, second] });
    expect(judgements.at(-1)).toEqual({ asked: "unheld gates", holds: [first, second, third, fourth] });
    expect(await readStanding(app)).toMatchObject({ stage: "entering", standing: [third, fourth] });
    expect(await readKnown(app)).toMatchObject({ nextMayHave: 2, alone: [] });
  });
});
