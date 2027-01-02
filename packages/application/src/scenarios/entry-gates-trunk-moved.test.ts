import { type CommitId, PolicySchema } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import { closingOf } from "../merge/change-record.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  beforeNextLastRound,
  benchWithEntryGate,
  type EntryBench,
  PROJECT_WITH_ENTRY_GATE,
  READ_BY_A_REVIEWER,
} from "../testing/entry-gates.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { namesOfGatesIn } from "../testing/rehearsals.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";
import { timesOfFakeGates } from "../testing/times-of-gates.ts";

const { checks: _checks, ...UNCHECKED } = PROJECT_WITH_ENTRY_GATE;
const PROJECT_WITHOUT_CHECKS = ProjectConfigSchema.parse(UNCHECKED);
const ONE_TRY = PolicySchema.parse({ ...READ_BY_A_REVIEWER, maxAttemptsPerStep: 1 });
const WORK = "src/stream-1.ts";
const JUDGED_ON_TOP = ["gates stream-1", "offer stream-1", "remote"];
const LAST_ROUND = ["gates stream-1", "unheld gate"];
const ENTRY = ["offer stream-1", "record", "merge stream-1"];

type Moment = "before the turn of the stream" | "once the round of the last gates is next";
const MOMENTS: readonly Moment[] = [
  "before the turn of the stream",
  "once the round of the last gates is next",
];

function actAt(moment: Moment, { app }: EntryBench, act: () => void): void {
  if (moment === "once the round of the last gates is next") {
    beforeNextLastRound(app, act);
    return;
  }
  const { onReview } = app.world;
  app.world.onReview = (request) => {
    app.world.onReview = onReview;
    act();
    return onReview(request);
  };
}

async function workOn(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function bodiesOf(app: TestApplication) {
  return (await historyOf(app, stream)).map(({ body }) => body);
}

async function lastGatesPassedIn(app: TestApplication) {
  const bodies = await bodiesOf(app);
  return bodies.filter((body) => body.type === "GatesPassed" && body.purpose === "entry");
}

function lastRoundsIn({ world }: TestApplication): number {
  return world.rounds.filter((round) => namesOfGatesIn(round).includes("sandbox")).length;
}

function goOnWithProject({ app, checks, records }: EntryBench, project = PROJECT_WITH_ENTRY_GATE) {
  const { store, world, ids, policy } = app;
  return testApplication({ store, world, ids, policy, checks, records, project });
}

describe.each(MOMENTS)("a trunk that moved from outside %s", (moment) => {
  it("has the stream put on top of it first, and one round of the last gates, on the commit that enters", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { world } = app;
    const { repository } = world.memory;
    let moved: CommitId | undefined;
    let logged = 0;
    actAt(moment, bench, () => {
      repository.land("notes.txt", "from elsewhere\n");
      moved = world.trunk;
      logged = world.log.length;
    });
    await workOn(app);

    const enteredAs = world.trunk;
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: enteredAs });
    expect(repository.lineOf(enteredAs).at(-2)).toBe(moved);
    const bodies = await bodiesOf(app);
    expect(bodies.filter(({ type }) => type === "StreamRebased")).toStrictEqual([
      { type: "StreamRebased", head: enteredAs, onto: moved },
    ]);
    expect(bodies.map(({ type }) => type)).not.toContain("StepRetryGranted");
    expect(foldersOfUnheldGate).toHaveLength(1);
    expect(lastRoundsIn(app)).toBe(1);
    expect(await lastGatesPassedIn(app)).toEqual([
      {
        type: "GatesPassed",
        purpose: "entry",
        commit: enteredAs,
        gates: ["sandbox"],
        times: timesOfFakeGates("install", "sandbox"),
      },
    ]);
    expect(world.log.slice(logged).filter((line) => !line.startsWith("review"))).toEqual([
      ...JUDGED_ON_TOP,
      ...LAST_ROUND,
      ...ENTRY,
    ]);
  });

  it("sends the stream back to a run when the two clash, with no last gate started on what it was", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    actAt(moment, bench, () => {
      expect(foldersOfUnheldGate).toEqual([]);
      app.world.memory.repository.land(WORK, "theirs\n");
    });
    await workOn(app);

    const bodies = await bodiesOf(app);
    expect(bodies.filter(({ type }) => type === "StepRetryGranted")).toMatchObject([
      { attempt: 2, feedback: { kind: "conflict", clashing: { count: 1, paths: [WORK] } } },
    ]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
    expect(foldersOfUnheldGate).toHaveLength(1);
    expect(await lastGatesPassedIn(app)).toMatchObject([{ commit: app.world.trunk }]);
  });

  it("has the record of a stream whose tries end there closed for the clash", async () => {
    const bench = benchWithEntryGate([], { policy: ONE_TRY });
    const { app, foldersOfUnheldGate, records } = bench;
    actAt(moment, bench, () => app.world.memory.repository.land(WORK, "theirs\n"));
    await workOn(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    expect(records.closings.map(({ reason }) => reason)).toEqual([closingOf("conflict")]);
    expect(foldersOfUnheldGate).toEqual([]);
  });

  it("starts no last gate when it already holds the branch, and the stream is in the trunk", async () => {
    const bench = benchWithEntryGate();
    const { app, foldersOfUnheldGate } = bench;
    const { memory } = app.world;
    actAt(moment, bench, () => {
      memory.repository.trunk = memory.headOf(stream);
    });
    await workOn(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
    expect(foldersOfUnheldGate).toEqual([]);
    expect(lastRoundsIn(app)).toBe(0);
    expect(memory.filesIn("memory://stream-1/tree")).toBeUndefined();
    expect((await lastGatesPassedIn(app)).map((body) => "gates" in body && body.gates)).toEqual(
      moment === "before the turn of the stream" ? [] : [[]],
    );
  });
});

it("a stream whose last gates refused it until its tries ended has its record closed for its tries, and not for a clash", async () => {
  const { app, records } = benchWithEntryGate(["refuses"], { policy: ONE_TRY });
  await workOn(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "proving" } });
  expect(records.closings.map(({ reason }) => reason)).toEqual([closingOf("attempts_exhausted")]);
});

it("a stream whose last gates could not run has its record closed for that, and not for a clash", async () => {
  const { app, records } = benchWithEntryGate();
  const { onGate } = app.world;
  app.world.onGate = (gate, seen, request) =>
    gate.name === "sandbox"
      ? { kind: "ended_by_signal", exitCode: null, printed: "" }
      : onGate(gate, seen, request);
  await workOn(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "proving" } });
  expect(records.closings.map(({ reason }) => reason)).toEqual([closingOf("could_not_run")]);
});

describe("a change on top of the trunk whose files no check at the remote passed", () => {
  const letInOnceChecksAreNamed = async (bench: EntryBench) => {
    const { app } = bench;
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    const later = goOnWithProject(bench);
    await tell(later, stream, { type: "AuthorizeStream" });
    return later;
  };
  const takenUpBeforeItsLastGates = async (bench: EntryBench) => {
    const { app } = bench;
    const { onGate } = app.world;
    app.world.onGate = (gate, seen, request) =>
      gate.name === "sandbox"
        ? { kind: "ended_by_signal", exitCode: null, printed: "" }
        : onGate(gate, seen, request);
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "proving" } });
    app.world.onGate = onGate;
    const later = goOnWithProject(bench);
    await tell(later, stream, { type: "ResumeStream" });
    return later;
  };

  it.each([
    ["at the turn of the stream", letInOnceChecksAreNamed],
    ["when an older boros left it at its last gates", takenUpBeforeItsLastGates],
  ])("goes back with the head it has, and has them passed before its last gates: %s", async (_when, goOn) => {
    const bench = benchWithEntryGate([], { project: PROJECT_WITHOUT_CHECKS });
    const { world } = bench.app;
    const under = world.trunk;
    const later = await goOn(bench);
    const head = world.memory.headOf(stream);
    const logged = world.log.length;
    const told = (await bodiesOf(later)).length;
    expect(world.log).not.toContain("remote");
    await runUntilIdle(later);

    expect(await statusOf(later, stream)).toMatchObject({ status: "merged", commit: head });
    expect((await bodiesOf(later)).filter(({ type }) => type === "StreamRebased")).toStrictEqual([
      { type: "StreamRebased", head, onto: under },
    ]);
    expect(world.log.slice(logged)).toEqual([...JUDGED_ON_TOP, ...LAST_ROUND, ...ENTRY]);
    const kindsSince = (await bodiesOf(later)).slice(told).map(({ type }) => type);
    const turns = kindsSince.filter((kind) => kind === "StreamRebased" || kind === "EntryGatesAwaited");
    expect(turns).toEqual(["StreamRebased", "EntryGatesAwaited"]);
  });

  it("goes straight to its last gates in a project that names no checks, with nobody asked of the remote", async () => {
    const { app, foldersOfUnheldGate } = benchWithEntryGate([], { project: PROJECT_WITHOUT_CHECKS });
    const compared = vi.spyOn(app.world, "hasFilesPassedByRemoteChecks");
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect((await bodiesOf(app)).map(({ type }) => type)).not.toContain("StreamRebased");
    expect(foldersOfUnheldGate).toHaveLength(1);
    expect(compared).not.toHaveBeenCalled();
  });
});
