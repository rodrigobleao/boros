import { type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project/project.ts";
import type { CommitsToCompare } from "../review/approved-comparison.ts";
import { runUntilIdle } from "../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import type { FakeChecks } from "../testing/checks.ts";
import { APPROVED, DONE } from "../testing/endings.ts";
import { type FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  approveWhileFileEntersTrunk,
  PROJECT_WITH_LAST_MUTATION_GATE,
  refuseFirstPriceOnNewerTrunk,
  refusePricesAtLastGate,
  THREE_TRIES_AND_EVERY_CHANGE_IS_READ,
} from "../testing/mended-after-approval.ts";
import {
  EVERY_CHANGE_IS_READ,
  FILE_OF_THE_STREAM,
  priceRounded,
  runsOfSteps,
} from "../testing/newer-trunk.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";
import {
  approveThenClash,
  commitsAssessedIn,
  FILE_OF_THE_TRUNK_ALONE,
  priceOfRun,
  readingsIn,
  worldWhoseReviewsAnswer,
} from "../testing/settled-clash.ts";

const FIRST_READING = "You are reviewing a change before it enters the trunk of this repository.";
const READING_OF_FINDINGS = "An earlier review found problems in it, and its author changed the work";
const cameBackAs = (commit: string | undefined) =>
  `A review approved it, as the commit ${commit}. It did not enter the trunk then, and it has come back since to be reviewed.`;
const cameBackAfterClashAs = (commit: string | undefined) =>
  `A review approved it, as the commit ${commit}. The trunk then refused it, because other work that entered first had changed the same lines, and that clash was settled since.`;
const approve = () => APPROVED;

type Parts = Readonly<{ policy?: Policy; project?: ProjectConfig; checks?: FakeChecks }>;

async function carryOut(world: FakeWorld, parts: Parts = {}): Promise<TestApplication> {
  const app = testApplication({ policy: EVERY_CHANGE_IS_READ, project: TEST_PROJECT, ...parts, world });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

function carryOutWithLastGateRefusing(world: FakeWorld, refusedRuns = [1], policy = EVERY_CHANGE_IS_READ) {
  world.onRun = ({ workspace: { path } }) => {
    world.memory.write(path, FILE_OF_THE_STREAM, priceOfRun(runsOfSteps({ world }).length));
    return DONE;
  };
  refusePricesAtLastGate(world, refusedRuns);
  return carryOut(world, { policy, project: PROJECT_WITH_LAST_MUTATION_GATE });
}

const openingsIn = (app: Pick<TestApplication, "world">) =>
  readingsIn(app).map(({ brief }) => brief.opening ?? "");

async function feedbackOfRetries(app: TestApplication): Promise<string[]> {
  return (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "StepRetryGranted" ? [body.feedback.kind] : [],
  );
}

function keepCommitsCompared(world: FakeWorld): CommitsToCompare[] {
  const compare = world.compareWithApprovedChange;
  const compared: CommitsToCompare[] = [];
  world.compareWithApprovedChange = (project, commits) => {
    compared.push(commits);
    return compare(project, commits);
  };
  return compared;
}

const differenceOfPrices = (approved: string | undefined, before: number, now: number) =>
  [
    `\nFile ${FILE_OF_THE_STREAM}`,
    "Only in the approved change:",
    `+the price of attempt ${before}`,
    "Only in the change as it is now:",
    `+the price of attempt ${now}`,
    `See the approved change whole with: git diff main...${approved}`,
    "See the change as it is now whole with: git diff main...HEAD\n",
  ].join("\n");

describe("the review of an approved change that came back with no clash", () => {
  it("is shown what its mend changed after its gates refused it on a newer trunk, and no file that only the trunk took", async () => {
    const world = worldWhoseReviewsAnswer([approveWhileFileEntersTrunk]);
    refuseFirstPriceOnNewerTrunk(world);
    const app = await carryOut(world);
    const [approved] = await commitsAssessedIn(app);
    const [first, afterRefusal = "", ...others] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["broken_after_rebase"]);
    expect(first).toContain(FIRST_READING);
    expect(afterRefusal).toContain(cameBackAs(approved));
    expect(afterRefusal).toContain(differenceOfPrices(approved, 1, 2));
    expect(app.world.memory.trunkFile(FILE_OF_THE_TRUNK_ALONE)).toBeDefined();
    expect(afterRefusal).not.toContain(FILE_OF_THE_TRUNK_ALONE);
    expect(others).toEqual([]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is shown what its mend changed after the mutation check refused the whole change as a last gate", async () => {
    const app = await carryOutWithLastGateRefusing(worldWhoseReviewsAnswer([]));
    const [approved] = await commitsAssessedIn(app);
    const [first, afterRefusal = ""] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["change_refused"]);
    expect(first).toContain(FIRST_READING);
    expect(afterRefusal).toContain(cameBackAs(approved));
    expect(afterRefusal).toContain(differenceOfPrices(approved, 1, 2));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is shown what its mend changed when the stream was parked by the refusal and taken up again", async () => {
    const world = worldWhoseReviewsAnswer([]);
    const oneTry = PolicySchema.parse({
      ...EVERY_CHANGE_IS_READ,
      maxAttemptsPerStep: 1,
      replan: { times: 0 },
    });
    world.onAnalyze = () => ({ answer: "stop", why: "The owner has to look." });
    const app = await carryOutWithLastGateRefusing(world, [1], oneTry);
    expect((await statusOf(app, stream)).status).toBe("parked");
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    const [approved] = await commitsAssessedIn(app);
    const [, takenUp = ""] = openingsIn(app);

    expect(takenUp).toContain(cameBackAs(approved));
    expect(takenUp).toContain(differenceOfPrices(approved, 1, 2));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("compares with the commit of the last of two approvals", async () => {
    const world = worldWhoseReviewsAnswer([]);
    const compared = keepCommitsCompared(world);
    const app = await carryOutWithLastGateRefusing(world, [1, 2], THREE_TRIES_AND_EVERY_CHANGE_IS_READ);
    const [first, second, third] = await commitsAssessedIn(app);
    const [, , afterSecond = ""] = openingsIn(app);

    expect(compared.map(({ approved, present }) => [approved, present])).toEqual([
      [first, second],
      [second, third],
    ]);
    expect(afterSecond).toContain(cameBackAs(second));
    expect(afterSecond).toContain(differenceOfPrices(second, 2, 3));
    expect(afterSecond).not.toContain(first);
  });

  it("is followed by one that is told its findings when it rejects the change, and compares nothing", async () => {
    const world = worldWhoseReviewsAnswer([approve, () => ({ verdict: "reject", findings: [priceRounded] })]);
    const compared = keepCommitsCompared(world);
    const app = await carryOutWithLastGateRefusing(world);
    const [, afterRefusal, afterRejection] = openingsIn(app);

    expect(afterRefusal).toContain("A review approved it");
    expect(afterRejection).toContain(READING_OF_FINDINGS);
    expect(afterRejection).toContain(`1. ${priceRounded.path}: ${priceRounded.problem}`);
    expect(afterRejection).not.toContain("A review approved it");
    expect(compared).toHaveLength(1);
  });

  it("is told of the clash that came since the approval, also when a check refused the change after it with no review between them", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash()]);
    const checks = new ChecksWithTrunkReadApart();
    checks.onChecks = (commit) =>
      world.memory.repository.filesOf(commit).get(FILE_OF_THE_STREAM) === priceOfRun(2)
        ? { kind: "failed", gate: "mutation", detail: "3 unnoticed" }
        : { kind: "passed" };
    const policy = THREE_TRIES_AND_EVERY_CHANGE_IS_READ;
    const app = await carryOut(world, { policy, project: PROJECT_CHECKED_ONCE_WHOLE, checks });
    const [approved] = await commitsAssessedIn(app);
    const [, afterBoth = "", ...others] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["conflict", "change_refused"]);
    expect(afterBoth).toContain(cameBackAfterClashAs(approved));
    expect(afterBoth).toContain("+the price of attempt 3\n");
    expect(others).toEqual([]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a review that reads the whole change, though it came back with no clash", () => {
  it("is that of a change whose approved commit is not found, word for word the first one", async () => {
    const world = worldWhoseReviewsAnswer([]);
    world.compareWithApprovedChange = async () => undefined;
    const app = await carryOutWithLastGateRefusing(world);
    const [first, afterRefusal] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["change_refused"]);
    expect(first).toContain(FIRST_READING);
    expect(afterRefusal).toBe(first);
  });

  it("is that of a change that changes no file once it is back", async () => {
    const world = worldWhoseReviewsAnswer([]);
    const compared = keepCommitsCompared(world);
    let assessed = 0;
    world.onChange = () =>
      ++assessed === 1 ? { paths: [FILE_OF_THE_STREAM], lines: 1 } : { paths: [], lines: 0 };
    const app = await carryOutWithLastGateRefusing(world);
    const [, afterRefusal] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["change_refused"]);
    expect(afterRefusal).toContain(FIRST_READING);
    expect(afterRefusal).toContain("This stream changed no file, so the diff is empty.");
    expect(afterRefusal).not.toContain("A review approved it");
    expect(compared).toEqual([]);
  });

  it("is that of a change planned again after the approval", async () => {
    const againstPlan = { ...priceRounded, stepAgainstRule: 1 };
    const world = worldWhoseReviewsAnswer([approve, () => ({ verdict: "reject", findings: [againstPlan] })]);
    const compared = keepCommitsCompared(world);
    const app = await carryOutWithLastGateRefusing(world);
    const [, afterRefusal, afterPlan] = openingsIn(app);

    expect((await historyOf(app, stream)).map(({ body }) => body.type)).toContain("StreamReplanned");
    expect(afterRefusal).toContain("A review approved it");
    expect(afterPlan).toContain(FIRST_READING);
    expect(afterPlan).not.toContain("A review approved it");
    expect(compared).toHaveLength(1);
  });

  it("is that of a change that no review approved, which asks nothing of what was approved", async () => {
    const world = worldWhoseReviewsAnswer([() => ({ verdict: "reject", findings: [priceRounded] })]);
    const compared = keepCommitsCompared(world);
    const app = await carryOut(world);

    expect(openingsIn(app)).toEqual([
      expect.stringContaining(FIRST_READING),
      expect.stringContaining(READING_OF_FINDINGS),
    ]);
    expect(compared).toEqual([]);
  });
});
