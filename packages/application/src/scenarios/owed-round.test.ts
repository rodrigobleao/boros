import { type GateOutcome, PolicySchema } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import {
  benchWithShortMend,
  bodiesOfStream,
  REFUSED_OVER_ONE_LINE,
  SHORT_MENDS_BEFORE_ENTRY_GATE,
  SHORT_MENDS_LET_IN,
  workOnStream,
} from "../testing/owed-rounds.ts";
import { statusOf, stream, tell } from "../testing/requests.ts";

const WORK = `src/${stream}.ts`;
const FOLDER = `memory://${stream}`;
const NO_TRY_AFTER_SHORT_MEND = PolicySchema.parse({ ...SHORT_MENDS_LET_IN, maxAttemptsPerStep: 2 });
const COULD_NOT_RUN: GateOutcome = { kind: "could_not_run", gate: "rules", detail: "The machine was lost." };
const { checks: _checks, ...UNCHECKED } = SHORT_MENDS_BEFORE_ENTRY_GATE;
const PROJECT_WITHOUT_CHECKS = ProjectConfigSchema.parse(UNCHECKED);
const ENTRY = ["gates stream-1", "unheld gate", "offer stream-1", "record", "merge stream-1"];
const ROUND_AT_REMOTE = ["offer stream-1", "remote"];

async function kindsFromReviewOn(app: TestApplication): Promise<string[]> {
  const kinds = (await bodiesOfStream(app)).map(({ type }) => type);
  return kinds.slice(kinds.indexOf("ReviewPassed"));
}

function listLogFromReviewOn({ world }: TestApplication): string[] {
  return world.log.slice(world.log.findIndex((line) => line.startsWith("review")) + 1);
}

async function waysOfMends(app: TestApplication) {
  return (await bodiesOfStream(app)).flatMap((body) => (body.type === "MendWent" ? [body.way] : []));
}

function duringReview({ world }: TestApplication, act: () => void): void {
  const { onReview } = world;
  world.onReview = (request) => {
    world.onReview = onReview;
    act();
    return onReview(request);
  };
}

function goOnWith(app: TestApplication, more: Parameters<typeof testApplication>[0]): TestApplication {
  const { store, world, ids, policy, checks, records } = app;
  return testApplication({
    store,
    world,
    ids,
    policy,
    checks,
    records,
    project: SHORT_MENDS_BEFORE_ENTRY_GATE,
    ...more,
  });
}

describe("a stream whose mend went the short way, once it is at the trunk", () => {
  it("is reviewed before the remote is asked, and has its commit judged there before any unheld gate and its record", async () => {
    const { app, checks, foldersOfUnheldGate, records } = benchWithShortMend();
    const integrate = vi.spyOn(app.world, "integrate");
    await workOnStream(app);

    const letInOnlyOncePassed = [
      SHORT_MENDS_BEFORE_ENTRY_GATE,
      stream,
      app.world.trunk,
      { kind: "round_owed" },
    ];
    expect(integrate.mock.calls).toEqual([letInOnlyOncePassed, letInOnlyOncePassed]);
    expect(listLogFromReviewOn(app)).toEqual([...ROUND_AT_REMOTE, ...ENTRY]);
    expect(await kindsFromReviewOn(app)).toEqual([
      "ReviewPassed",
      "OwedRoundAwaited",
      "GatesPassed",
      "EntryGatesAwaited",
      "GatesPassed",
      "ChangeRecorded",
      "StreamMerged",
      "TrunkPassed",
    ]);
    expect(checks.judged).toEqual([checks.judged[0], app.world.trunk]);
    expect([foldersOfUnheldGate.length, records.asked.length]).toEqual([1, 1]);
  });

  it("is judged there without what was written in its folder since the seal", async () => {
    const { app, checks } = benchWithShortMend([COULD_NOT_RUN]);
    const { memory } = app.world;
    duringReview(app, () => memory.write(FOLDER, "loose.txt", "in no commit\n"));
    await workOnStream(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "checking" } });
    const sealed = memory.headOf(stream);
    memory.write(FOLDER, "loose.txt", "in no commit\n");

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);

    const [, first, again] = checks.judged;
    if (first === undefined || again === undefined) throw new Error("The round owed was not asked twice.");
    expect(first).toBe(sealed);
    expect(again).not.toBe(sealed);
    expect(memory.repository.filesOf(again)).toEqual(memory.repository.filesOf(sealed));
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: sealed });
  });

  it("is put on top of a trunk that moved first, and the round of that rebase is the one it owed", async () => {
    const { app, checks, foldersOfUnheldGate } = benchWithShortMend();
    const { repository } = app.world.memory;
    duringReview(app, () => repository.land("notes.txt", "from elsewhere\n"));
    await workOnStream(app);

    expect(listLogFromReviewOn(app)).toEqual(["gates stream-1", ...ROUND_AT_REMOTE, ...ENTRY]);
    const kinds = await kindsFromReviewOn(app);
    expect(kinds).toContain("StreamRebased");
    expect(kinds).not.toContain("OwedRoundAwaited");
    const judged = checks.judged.at(-1);
    if (judged === undefined) throw new Error("Nothing was judged.");
    expect(repository.filesOf(judged)).toEqual(repository.filesOf(app.world.trunk));
    expect(foldersOfUnheldGate).toHaveLength(1);
  });

  it("is rebased when the trunk moved while it waited, and those files are judged there too", async () => {
    const { app, checks } = benchWithShortMend();
    const { repository } = app.world.memory;
    const { onChecks } = checks;
    checks.onChecks = (commit) => {
      if (checks.judged.length === 2) repository.land("notes.txt", "from elsewhere\n");
      return onChecks(commit);
    };
    await workOnStream(app);

    expect(checks.judged).toHaveLength(3);
    const kinds = await kindsFromReviewOn(app);
    expect(kinds.slice(0, 4)).toEqual(["ReviewPassed", "OwedRoundAwaited", "GatesPassed", "StreamRebased"]);
    expect(kinds).not.toContain("ChangeAssessed");
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
  });

  it("has the whole round after the seal that settles a clash, and none again at the trunk", async () => {
    const { app, checks } = benchWithShortMend();
    duringReview(app, () => app.world.memory.repository.land(WORK, "theirs\n"));
    await workOnStream(app);

    const kinds = await kindsFromReviewOn(app);
    expect(kinds.filter((kind) => kind === "ChecksAwaited")).toHaveLength(1);
    expect(kinds).not.toContain("OwedRoundAwaited");
    expect(checks.judged).toEqual([checks.judged[0], app.world.trunk]);
  });

  it.each([
    ["in few lines", REFUSED_OVER_ONE_LINE],
    ["by another check", { kind: "failed", gate: "static", detail: "src/other.ts:1", certain: true }],
  ] as const)(
    "has a run told of the refusal as for a whole change, and its mend judged whole, when it is refused %s",
    async (_how, refusal) => {
      const { app, checks, foldersOfUnheldGate, records } = benchWithShortMend([refusal]);
      const askedAtRefusal: number[] = [];
      const { onChecks } = checks;
      checks.onChecks = (commit) => {
        askedAtRefusal.push(foldersOfUnheldGate.length + records.asked.length);
        return onChecks(commit);
      };
      await workOnStream(app);

      expect(await waysOfMends(app)).toEqual([
        { kind: "short" },
        { kind: "whole", why: { kind: "round_owed" } },
      ]);
      const bodies = await bodiesOfStream(app);
      expect(bodies.findLast(({ type }) => type === "StepRetryGranted")).toMatchObject({
        feedback: { kind: "change_refused", gate: refusal.gate, detail: refusal.detail },
      });
      const { opening } = runsOfSteps(app).at(-1)?.brief ?? {};
      expect(opening).toContain("Every step of this request was done and committed.");
      expect(opening).not.toContain("You are mending one refusal");
      const mended = bodies.slice(bodies.findLastIndex(({ type }) => type === "StepSealed"));
      expect(mended.map(({ type }) => type).slice(0, 4)).toEqual([
        "StepSealed",
        "ChecksAwaited",
        "GatesPassed",
        "ChangeAssessed",
      ]);
      expect(askedAtRefusal).toEqual([0, 0, 0]);
      expect(checks.judged.at(-1)).toBe(app.world.trunk);
    },
  );

  it("still owes it after it stopped for that refusal and was taken up again", async () => {
    const { app } = benchWithShortMend([REFUSED_OVER_ONE_LINE], { policy: NO_TRY_AFTER_SHORT_MEND });
    await workOnStream(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { owedRound: "owed" } });
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
  });

  it("waits for no round, and enters, when its project stopped naming checks before the trunk", async () => {
    const { app, checks } = benchWithShortMend([COULD_NOT_RUN]);
    await workOnStream(app);
    const unchecked = goOnWith(app, { project: PROJECT_WITHOUT_CHECKS });
    await tell(unchecked, stream, { type: "ResumeStream" });
    await runUntilIdle(unchecked);
    expect(await statusOf(unchecked, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
    expect(checks.judged).toHaveLength(2);
  });

  it("is told that nothing is owed at the trunk when its project names no checks there", async () => {
    const { app, checks } = benchWithShortMend();
    const { onReview } = app.world;
    app.world.onReview = () => ({ kind: "failed", why: "the reviewer crashed" });
    await workOnStream(app);
    app.world.onReview = onReview;
    const integrate = vi.spyOn(app.world, "integrate");
    const unchecked = goOnWith(app, { project: PROJECT_WITHOUT_CHECKS });
    await tell(unchecked, stream, { type: "ResumeStream" });
    await runUntilIdle(unchecked);
    expect(await statusOf(unchecked, stream)).toMatchObject({ status: "merged" });
    expect(integrate.mock.calls).toEqual([[PROJECT_WITHOUT_CHECKS, stream, app.world.trunk, undefined]]);
    expect(await kindsFromReviewOn(unchecked)).not.toContain("OwedRoundAwaited");
    expect(checks.judged).toHaveLength(1);
  });
});
