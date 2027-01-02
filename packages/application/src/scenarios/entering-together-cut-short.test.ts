import type { GateOutcome, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readKnown } from "../testing/batches-kept.ts";
import { cancel } from "../testing/entering-batch.ts";
import {
  ahead,
  type EntriesWatched,
  EVERY_CHECK,
  listEntered,
  listOrderOfEntry,
  nameStreams,
  openShopBehindOne,
} from "../testing/entries-watched.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { statusOf } from "../testing/requests.ts";

const THREE = nameStreams(3);
const PASSED = { kind: "passed" } as const;
const COULD_NOT_RUN = { kind: "could_not_run", gate: "verify", detail: "no machine" } as const;

function answerFirstRoundOfBatch(
  watched: EntriesWatched,
  answer: () => GateOutcome | Promise<GateOutcome>,
): void {
  watched.onRemote = (holds) => {
    if (holds.length < 2) return PASSED;
    watched.onRemote = () => PASSED;
    return answer();
  };
}

const failToJudge = () => {
  throw new Error("The checks at the remote did not judge the commit.");
};

const remoteRoundsOf = ({ rounds }: EntriesWatched) =>
  rounds.filter(({ asked, holds }) => asked === "remote" && !holds.includes(ahead)).map(({ holds }) => holds);

describe("a batch that the policy lets in, during its round at the remote", () => {
  const [one, two, three] = THREE;
  if (!one || !two || !three) throw new Error("There are not three.");

  it.each([
    { stopped: one, others: [two, three] },
    { stopped: two, others: [one, three] },
  ])("is undone by a cancel of $stopped, and the others enter together", async ({ stopped, others }) => {
    const { app, watched, goOn } = await openShopBehindOne(THREE, 3);
    answerFirstRoundOfBatch(watched, async () => {
      expect((await cancel(app, stopped)).kind).toBe("accepted");
      return PASSED;
    });
    await goOn();
    expect(remoteRoundsOf(watched)).toEqual([THREE, others]);
    expect(watched.moves).toEqual([
      { entered: [ahead], passed: EVERY_CHECK },
      { entered: others, passed: EVERY_CHECK },
    ]);
    expect((await statusOf(app, stopped)).status).toBe("parked");
  });

  it("is undone when its last is parked, and the others enter together", async () => {
    const { app, watched, goOn } = await openShopBehindOne(THREE, 3);
    answerFirstRoundOfBatch(watched, () => COULD_NOT_RUN);
    await goOn();
    expect(remoteRoundsOf(watched)).toEqual([THREE, [one, two]]);
    expect(listEntered(watched)).toEqual([[ahead], [one, two]]);
    expect((await statusOf(app, three)).status).toBe("parked");
  });

  it("is made again on a trunk that was moved from outside, and charges nobody", async () => {
    const { app, watched, goOn } = await openShopBehindOne(THREE, 3);
    answerFirstRoundOfBatch(watched, () => {
      app.world.memory.repository.land("notes.txt", "from elsewhere\n");
      return PASSED;
    });
    await goOn();
    expect(remoteRoundsOf(watched)).toEqual([THREE, THREE]);
    expect(watched.moves).toEqual([
      { entered: [ahead], passed: EVERY_CHECK },
      { entered: THREE, passed: EVERY_CHECK },
    ]);
    expect(app.world.memory.trunkFile("notes.txt")).toBeDefined();
    for (const stream of THREE) {
      const kinds = await kindsInLogOf(app, stream);
      for (const charge of ["GatesFailed", "StepRetryGranted"]) expect(kinds).not.toContain(charge);
    }
  });
});

describe("a policy whose number changes while a batch is under way", () => {
  const streams = nameStreams(6);
  const named = (...numbers: readonly number[]): StreamId[] =>
    numbers.flatMap((number) => streams[number - 1] ?? []);

  it.each([
    { before: 3, after: 1, entered: [[1, 2, 3], [4], [5], [6]] },
    { before: 3, after: 2, entered: [[1, 2, 3], [4, 5], [6]] },
    { before: 2, after: 3, entered: [[1, 2], [3, 4, 5], [6]] },
  ])(
    "lets that batch go on to its end, and holds for the next: from $before to $after",
    async ({ before, after, entered }) => {
      const { app, watched, startBoros, goOn } = await openShopBehindOne(streams, before);
      answerFirstRoundOfBatch(watched, failToJudge);
      await goOn();
      expect(listEntered(watched)).toEqual([[ahead]]);
      expect((await readKnown(app))?.batch).toMatchObject({ stage: "closed" });
      await goOn(startBoros("second", after));
      expect(listEntered(watched)).toEqual([[ahead], ...entered.map((each) => named(...each))]);
      expect(await listOrderOfEntry(app)).toEqual([ahead, ...streams]);
      for (const { passed } of watched.moves) expect(passed).toEqual(EVERY_CHECK);
    },
  );

  it("lets those that stand enter together when it is lowered to 1 while a third is being judged on them", async () => {
    const { app, watched, startBoros, goOn } = await openShopBehindOne(streams, 4);
    const [third] = named(3);
    watched.onGate = (gate, _holds, stream) => {
      if (gate === "tests" && stream === third) throw new Error("The disk was away.");
      return PASSED;
    };
    await goOn();
    expect((await readKnown(app))?.batch).toMatchObject({ stage: "gathering", putOnAnother: named(2, 3) });
    watched.onGate = () => PASSED;
    await goOn(startBoros("second", 1));
    expect(listEntered(watched)).toEqual([[ahead], named(1, 2), named(3), named(4), named(5), named(6)]);
    for (const { passed } of watched.moves) expect(passed).toEqual(EVERY_CHECK);
  });
});

describe("a store whose streams joined the line under a boros that knew no batch", () => {
  it("has them enter together, those that were waiting and the one whose entry had begun", async () => {
    const { app, watched, startBoros, goOn } = await openShopBehindOne(THREE, 1);
    expect(await readKnown(app)).toBeUndefined();
    await goOn(startBoros("second", 4));
    expect(watched.moves).toEqual([{ entered: [ahead, ...THREE], passed: EVERY_CHECK }]);
    expect(await listOrderOfEntry(app)).toEqual([ahead, ...THREE]);
  });

  it("has them enter together when the round of the first was already asked at the remote", async () => {
    const { app, watched, startBoros, goOn } = await openShopBehindOne(THREE, 1);
    watched.onRemote = failToJudge;
    await goOn();
    const [one] = THREE;
    if (!one) throw new Error("There is no first.");
    expect(await statusOf(app, one)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect(await readKnown(app)).toBeUndefined();
    watched.onRemote = () => PASSED;
    await goOn(startBoros("second", 3));
    expect(watched.moves).toEqual([
      { entered: [ahead], passed: EVERY_CHECK },
      { entered: THREE, passed: EVERY_CHECK },
    ]);
  });
});
