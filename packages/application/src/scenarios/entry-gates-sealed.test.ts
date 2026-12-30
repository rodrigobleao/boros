import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { isSealedByBoros } from "../gates/sealed-commit.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  beforeNextLastRound,
  benchWithEntryGate,
  commitBesideBoros,
  type EntryBench,
  moveBranchTo,
} from "../testing/entry-gates.ts";
import { FakeWorld, type TestApplication } from "../testing/fakes.ts";
import { namesOfGatesIn } from "../testing/rehearsals.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps, until } from "../testing/requests.ts";
import { historyOfBodies } from "../testing/stored.ts";

function sayNotSealed(commit: CommitId): string {
  return `The branch of the stream stream-1 is at the commit ${commit}. boros did not seal it as the change that enters the trunk, so no unheld gate was started.`;
}

async function workOnTwoSteps(app: TestApplication): Promise<void> {
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
}

function putCommitOfAnotherWhenReviewed({ app }: EntryBench): () => CommitId | undefined {
  let put: CommitId | undefined;
  app.world.onReview = () => {
    put = commitBesideBoros(app);
    return { verdict: "approve", findings: [] };
  };
  return () => put;
}

function lastRoundsAsked({ app }: EntryBench): number {
  return app.world.rounds.filter((round) => namesOfGatesIn(round).includes("sandbox")).length;
}

describe("the last round before the trunk, for a branch that boros did not leave where it is", () => {
  it("starts no gate, writes no copy and runs no setup for a commit put there before the gate, and the stream stops saying which", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { world } = app;
    const started = world.trunk;
    const put = putCommitOfAnotherWhenReviewed(bench);
    await workOnTwoSteps(app);

    const planted = put();
    if (planted === undefined) throw new Error("Nothing was put on the branch.");
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect((await historyOf(app, stream)).at(-1)?.body).toMatchObject({ detail: sayNotSealed(planted) });
    expect(foldersOfUnheldGate).toEqual([]);
    expect(lastRoundsAsked(bench)).toBe(0);
    expect(world.memory.filesIn("memory://stream-1/tree")).toBeUndefined();
    expect(bench.records.asked).toEqual([]);
    expect(world.trunk).toBe(started);
    expect((await historyOf(app, stream)).map(({ body }) => body.type)).not.toContain("StreamRebased");

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(foldersOfUnheldGate).toEqual([]);
  });

  it("never starts the gate again for a commit put there between its pass and the entry, and the stream stops saying which", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { world } = app;
    const started = world.trunk;
    let planted: CommitId | undefined;
    bench.records.onOpen = () => {
      planted ??= commitBesideBoros(app);
    };
    await workOnTwoSteps(app);

    if (planted === undefined) throw new Error("Nothing was put on the branch.");
    const history = (await historyOf(app, stream)).map(({ body }) => body);
    expect(history).toContainEqual({ type: "StreamRebased", head: planted });
    expect(history.at(-1)).toMatchObject({ type: "StreamParked", detail: sayNotSealed(planted) });
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(foldersOfUnheldGate).toHaveLength(1);
    expect(lastRoundsAsked(bench)).toBe(1);
    expect(world.trunk).toBe(started);
  });

  it("starts nothing for a commit put there once the round was next, also when the trunk moved, and the stream stops saying which", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { memory } = app.world;
    let planted: CommitId | undefined;
    beforeNextLastRound(app, () => {
      planted = commitBesideBoros(app);
      memory.repository.land("notes.txt", "from elsewhere\n");
    });
    await workOnTwoSteps(app);

    if (planted === undefined) throw new Error("Nothing was put on the branch.");
    const history = (await historyOf(app, stream)).map(({ body }) => body);
    expect(history.at(-1)).toMatchObject({ type: "StreamParked", detail: sayNotSealed(planted) });
    expect(history.map(({ type }) => type)).not.toContain("StreamRebased");
    expect(memory.headOf(stream)).toBe(planted);
    expect(foldersOfUnheldGate).toEqual([]);
    expect(lastRoundsAsked(bench)).toBe(0);
  });

  it("starts no gate for a branch that was moved back to the commit of an earlier step", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { world } = app;
    let ofFirstStep: CommitId | undefined;
    world.onReview = () => {
      if (ofFirstStep !== undefined) moveBranchTo(app, ofFirstStep);
      return { verdict: "approve", findings: [] };
    };
    world.onRun = ({ step, workspace }) => {
      world.memory.write(workspace.path, `step-${step}.txt`, "written\n");
      if (step === 1) ofFirstStep = world.memory.headOf(stream);
      return { kind: "answered", answer: { status: "done", summary: "Done." } };
    };
    await workOnTwoSteps(app);

    if (ofFirstStep === undefined) throw new Error("No second step ran.");
    expect((await historyOf(app, stream)).at(-1)?.body).toMatchObject({ detail: sayNotSealed(ofFirstStep) });
    expect(foldersOfUnheldGate).toEqual([]);
  });

  it("never starts them for a stream that is told to stop while its round is made ready", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { world } = app;
    const forget = world.forgetRound;
    let isTold = false;
    world.forgetRound = async (ref) => {
      if (!isTold) {
        isTold = true;
        await tell(app, stream, { type: "CancelStream" });
        await until(() => world.stopped.length > 0);
      }
      await forget(ref);
    };
    await workOnTwoSteps(app);

    expect(isTold).toBe(true);
    expect(foldersOfUnheldGate).toEqual([]);
    expect(lastRoundsAsked(bench)).toBe(0);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
  });
});

const commit = (letter: string) => CommitIdSchema.parse(letter.repeat(40));
const [first, second, third, trunk] = ["a", "b", "c", "f"].map(commit);
const sealed = (head: CommitId | undefined, step = 0) => ({ type: "StepSealed", step, commit: head });
const rebasedByBoros = (head: CommitId | undefined) => ({ type: "StreamRebased", head, onto: trunk });
const movedByAnother = (head: CommitId | undefined) => ({ type: "StreamRebased", head });

describe("whether boros sealed a commit for a stream", () => {
  it.each([
    ["the commit of a step that was sealed", [sealed(first)], true],
    ["the commit of an earlier step", [sealed(first), sealed(second, 1)], true],
    ["the head that boros made of a sealed one", [sealed(second), rebasedByBoros(first)], true],
    ["the head after two rebases", [sealed(second), rebasedByBoros(third), rebasedByBoros(first)], true],
    ["a head that something else moved the branch to", [sealed(second), movedByAnother(first)], false],
    [
      "the rebase of a head that boros did not seal",
      [sealed(second), movedByAnother(third), rebasedByBoros(first)],
      false,
    ],
    [
      "the rebase of a step that was sealed after something else moved the branch",
      [sealed(second), movedByAnother(third), sealed(second), rebasedByBoros(first)],
      true,
    ],
    ["a rebase with no seal before it", [rebasedByBoros(first)], false],
    ["a commit that the log does not name", [sealed(second)], false],
    ["a commit of a log that says nothing", [], false],
  ])("is told of %s", (_which, bodies, isSealed) => {
    const history = historyOfBodies(
      StreamIdSchema.parse("stream-1"),
      bodies.map((body, index): [number, unknown] => [index + 1, body]),
    );
    expect(isSealedByBoros(history, commit("a"))).toBe(isSealed);
  });
});

it("a setup is run again in a copy that was written anew, when the round is asked for again", async () => {
  const bench = benchWithEntryGate();
  const { world } = bench.app;
  const onGate = world.onGate;
  const setups: string[] = [];
  let isCut = false;
  world.onGate = (gate, seen, request) => {
    if (!namesOfGatesIn(request).includes("sandbox")) return onGate(gate, seen, request);
    if (gate.name === "install") setups.push(request.ref.id);
    if (gate.name === "sandbox" && !isCut) {
      isCut = true;
      throw new Error("The round was cut short.");
    }
    return onGate(gate, seen, request);
  };
  await workOnTwoSteps(bench.app);

  expect(await statusOf(bench.app, stream)).toMatchObject({ status: "merged" });
  expect(setups).toHaveLength(2);
  expect(new Set(setups).size).toBe(1);
  expect(world.trunk).not.toBe(FakeWorld.commit(0));
});
