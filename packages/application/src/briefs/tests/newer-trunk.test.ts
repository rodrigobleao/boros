import { type Finding, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import type { FakeEnding } from "../../testing/endings.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  basesOfRuns,
  EVERY_CHANGE_IS_READ,
  FILE_OF_THE_STREAM,
  FILE_THAT_ENTERED,
  letFileEnterTrunkOnce,
  priceRounded,
  refuseFirstReading,
  replantings,
  routeNotNamed,
  routeThatNeedsTheTrunk,
  runsOfSteps,
  TEXT_FROM_ELSEWHERE,
  workOnTwoSteps,
} from "../../testing/newer-trunk.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

const TRUNK_AT_THE_START = "0000000000000000000000000000000000000000";
const THREE_ROUNDS = { fromTier: "T0", maxRounds: 3 };
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

const FOUND_BY_THE_REVIEW = [
  "1. docs/routes.md:8: The table of routes does not name the route of refunds.",
  "   What shows it: main holds src/routes/refunds.ts since this change started.",
  "2. src/model.ts: The price is rounded too early.",
  "   What shows it: priceOf(10.05, 0.5) gives 5.03.",
  "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.",
].join("\n");
const MOVED = "The trunk took other work since, and the repair of a problem above needs what it holds now.";
const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";
const TOLD_OF_THE_CLASH = [
  `${PUT_ON_THE_TRUNK} Where both changed the same lines, the file holds both versions, between lines that start with <<<<<<<, ======= and >>>>>>>.`,
  "Make each of those files right: keep what the trunk did and what this request asks for, and leave none of those lines behind. Then make the checks pass.",
  "These lines hold such a mark, and those files may hold more of them than are listed:",
  "src/stream-1.ts, line 1: <<<<<<< the trunk",
  "src/stream-1.ts, line 14: >>>>>>> the stream",
].join("\n");
const REPORT = "End with your report: whether the step is done";

async function refusedOnce(findings: Finding[], entered?: string, policy = EVERY_CHANGE_IS_READ) {
  const app = testApplication({ policy });
  const filesAtStart: (string | undefined)[] = [];
  app.world.onRun = ({ workspace }) => {
    filesAtStart.push(app.world.memory.read(workspace.path, FILE_THAT_ENTERED));
    return DONE;
  };
  refuseFirstReading(app.world, findings, entered);
  await workOnTwoSteps(app);
  return { app, filesAtStart, trunkThatMoved: app.world.memory.repository.lineOf(app.world.trunk)[1] };
}

function briefOfLastRun(app: TestApplication) {
  return runsOfSteps(app).at(-1)?.brief ?? { opening: "" };
}

describe("a change refused for what only a newer trunk holds", () => {
  it("has the file that entered in the folder of its next run, which stands on the trunk that has it, and merges", async () => {
    const { app, filesAtStart, trunkThatMoved } = await refusedOnce(
      [routeThatNeedsTheTrunk, priceRounded],
      FILE_THAT_ENTERED,
    );

    expect(filesAtStart).toEqual([undefined, undefined, TEXT_FROM_ELSEWHERE]);
    expect(await basesOfRuns(app)).toEqual([TRUNK_AT_THE_START, TRUNK_AT_THE_START, trunkThatMoved]);
    expect(replantings(app)).toEqual(["replant stream-1"]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
    expect(app.world.memory.trunkFile(FILE_THAT_ENTERED)).toBe(TEXT_FROM_ELSEWHERE);
    expect(app.world.memory.trunkFile(FILE_OF_THE_STREAM)).toContain("wrote the line 9");
  });

  it("is told every finding and that the work was put on the newer trunk, and of no clash", async () => {
    const { app } = await refusedOnce([routeThatNeedsTheTrunk, priceRounded], FILE_THAT_ENTERED);
    const { opening, followUp } = briefOfLastRun(app);

    const found = `${FOUND_BY_THE_REVIEW}\n${MOVED}\n${PUT_ON_THE_TRUNK}\n\n${REPORT}`;
    expect(opening).toContain(
      `\n\nThe work of this step passed the checks on an older trunk. A review of it found these problems:\n${found}`,
    );
    expect(followUp?.startsWith(`A review of your work found these problems:\n${found}`)).toBe(true);
    expect(`${opening}${followUp}`).not.toContain("<<<<<<<");
  });

  it("is told every finding and which lines hold the marks when the work clashed there, and merges once settled", async () => {
    const { app } = await refusedOnce([routeThatNeedsTheTrunk, priceRounded], FILE_OF_THE_STREAM);
    const { opening, followUp } = briefOfLastRun(app);

    const found = `${FOUND_BY_THE_REVIEW}\n${MOVED}\n${TOLD_OF_THE_CLASH}\n\n${REPORT}`;
    expect(opening).toContain(
      `\n\nThe work of this step passed the checks on an older trunk. A review of it found these problems:\n${found}`,
    );
    expect(followUp?.startsWith(`A review of your work found these problems:\n${found}`)).toBe(true);
    expect(replantings(app)).toEqual(["replant stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is put there for the rescue too, which hears it in a session of its own", async () => {
    const rescue = { runtime: "fake", model: "the-strongest" };
    const oneRound = PolicySchema.parse({
      ...EVERY_CHANGE_IS_READ,
      review: { fromTier: "T0", maxRounds: 1 },
      routes: { ...EVERY_CHANGE_IS_READ.routes, rescue },
    });
    const { app, filesAtStart } = await refusedOnce(
      [routeThatNeedsTheTrunk, priceRounded],
      FILE_THAT_ENTERED,
      oneRound,
    );

    const rescued = runsOfSteps(app).at(-1);
    expect(rescued).toMatchObject({ route: rescue });
    expect(rescued?.session).toBeUndefined();
    expect(rescued?.brief.opening).toContain(`${FOUND_BY_THE_REVIEW}\n${MOVED}\n${PUT_ON_THE_TRUNK}\n\n`);
    expect(filesAtStart.at(-1)).toBe(TEXT_FROM_ELSEWHERE);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("starts its next run on the trunk that has the file also when the refused change changes no file", async () => {
    const app = testApplication({ policy: EVERY_CHANGE_IS_READ });
    const filesAtStart: string[][] = [];
    app.world.onRun = ({ workspace }) => {
      const files = [...(app.world.memory.filesIn(workspace.path)?.keys() ?? [])];
      filesAtStart.push(files.filter((path) => path !== FILE_OF_THE_STREAM));
      if (filesAtStart.length === 1) app.world.memory.remove(workspace.path, FILE_OF_THE_STREAM);
      return DONE;
    };
    refuseFirstReading(app.world, [routeThatNeedsTheTrunk], FILE_THAT_ENTERED);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const events = (await historyOf(app, stream)).map(({ body }) => body);
    expect(events.find(({ type }) => type === "ChangeAssessed")).toMatchObject({ files: 0 });
    expect(filesAtStart).toEqual([[], [FILE_THAT_ENTERED]]);
    expect(await basesOfRuns(app)).toEqual([
      TRUNK_AT_THE_START,
      app.world.memory.repository.lineOf(app.world.trunk)[1],
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("makes a folder that is gone again, on the trunk as it is now, and tells the run what became of its work", async () => {
    const app = testApplication({ policy: EVERY_CHANGE_IS_READ });
    refuseFirstReading(app.world, [routeThatNeedsTheTrunk], FILE_THAT_ENTERED);
    const { clearAndKeepReviewed } = app.world;
    app.world.clearAndKeepReviewed = async (project, id, reviewed) => {
      await clearAndKeepReviewed(project, id, reviewed);
      if (runsOfSteps(app).length === 1) app.world.memory.discard(id);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.opened).toContain("reopen stream-1");
    expect(briefOfLastRun(app).followUp).toContain(`${MOVED}\n${PUT_ON_THE_TRUNK}\n\n`);
    expect((await basesOfRuns(app)).at(-1)).not.toBe(TRUNK_AT_THE_START);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a change refused with no need of a newer trunk, or with none to be put on", () => {
  it.each([
    ["no finding says it and the trunk moved", [routeNotNamed, priceRounded], FILE_THAT_ENTERED],
    ["a finding says it and the trunk did not move", [routeThatNeedsTheTrunk, priceRounded], undefined],
  ])("stays where it is and is told what it is told today, when %s", async (_when, findings, entered) => {
    const { app, filesAtStart } = await refusedOnce(findings, entered);
    const { opening, followUp } = briefOfLastRun(app);

    expect(replantings(app)).toEqual([]);
    expect(app.world.opened.filter((order) => order.startsWith("reopen"))).toEqual(["reopen stream-1"]);
    expect(filesAtStart).toEqual([undefined, undefined, undefined]);
    expect(await basesOfRuns(app)).toEqual([TRUNK_AT_THE_START, TRUNK_AT_THE_START, TRUNK_AT_THE_START]);
    expect(opening).toContain(
      `\n\nThe work of this step is in this folder and passes the checks. A review of it found these problems:\n${FOUND_BY_THE_REVIEW}\n\n${REPORT}`,
    );
    expect(
      followUp?.startsWith(
        `A review of your work found these problems:\n${FOUND_BY_THE_REVIEW}\n\n${REPORT}`,
      ),
    ).toBe(true);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a change refused again for the trunk that its work was already put on", () => {
  it("stays where it is and is told what a repair on that trunk is told today", async () => {
    const app = testApplication({
      policy: PolicySchema.parse({ ...EVERY_CHANGE_IS_READ, review: THREE_ROUNDS }),
    });
    app.world.onReview = ({ attempt }) => {
      if (attempt === 3) return { verdict: "approve", findings: [] };
      letFileEnterTrunkOnce(app.world, FILE_THAT_ENTERED);
      return { verdict: "reject", findings: [routeThatNeedsTheTrunk, priceRounded] };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [, first, second] = runsOfSteps(app).map(({ brief }) => brief.followUp ?? "");
    expect(first).toContain(`${FOUND_BY_THE_REVIEW}\n${MOVED}\n${PUT_ON_THE_TRUNK}\n\n${REPORT}`);
    expect(second).toContain(`${FOUND_BY_THE_REVIEW}\n\n${REPORT}`);
    expect(replantings(app)).toEqual(["replant stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("what a refusal for a newer trunk costs", () => {
  async function eventsUpToSecondReading(findings: Finding[]) {
    const { app } = await refusedOnce(findings, FILE_THAT_ENTERED);
    const events = (await historyOf(app, stream)).map(({ body }) => body);
    return events
      .slice(0, events.findIndex(({ type }) => type === "ReviewPassed") + 1)
      .map((body) => ("attempt" in body ? `${body.type} ${body.attempt}` : body.type));
  }

  it("is one round of review, with no more events and no more attempts than the same refusal without the field", async () => {
    const withTheField = await eventsUpToSecondReading([routeThatNeedsTheTrunk]);
    expect(withTheField).toEqual(await eventsUpToSecondReading([routeNotNamed]));
    expect(withTheField.filter((event) => event === "StepRetryGranted 1")).toHaveLength(1);
    expect(withTheField.filter((event) => event === "ReviewRejected")).toHaveLength(1);
  });

  it("leaves the rounds of review as they were: a trunk that moves before each reading gives none back", async () => {
    const app = testApplication({ policy: EVERY_CHANGE_IS_READ });
    app.world.onReview = ({ attempt }) => {
      letFileEnterTrunkOnce(app.world, `src/routes/${attempt}.ts`);
      return { verdict: "reject", findings: [routeThatNeedsTheTrunk] };
    };
    await workOnTwoSteps(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "review_not_converging",
    });
    const { maxRounds } = EVERY_CHANGE_IS_READ.review;
    expect(app.world.requests.filter(({ purpose }) => purpose === "review")).toHaveLength(maxRounds);
    expect(replantings(app)).toHaveLength(maxRounds - 1);
  });
});
