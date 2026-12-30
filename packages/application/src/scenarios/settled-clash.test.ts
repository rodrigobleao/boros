import { MAX_FINDINGS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { CommitsToCompare } from "../review/approved-comparison.ts";
import { MAX_DIFFERENCE_SHOWN_CHARS } from "../review/settled-clash-told.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, mortal } from "../testing/deaths.ts";
import { APPROVED } from "../testing/endings.ts";
import { type FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { EVERY_CHANGE_IS_READ, FILE_OF_THE_STREAM, priceRounded } from "../testing/newer-trunk.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import {
  approveThenClash,
  clashOnTrunk,
  commitsAssessedIn,
  FILE_OF_THE_TRUNK_ALONE,
  readingsIn,
  worldWhoseReviewsAnswer,
} from "../testing/settled-clash.ts";

const FIRST_READING = "You are reviewing a change before it enters the trunk of this repository.";
const READING_OF_FINDINGS = "An earlier review found problems in it, and its author changed the work";
const approvedAs = (commit: string | undefined) => `A review approved it, as the commit ${commit}. The trunk`;
const reject = () => ({ verdict: "reject" as const, findings: [priceRounded] });

async function carryOut(world: FakeWorld, policy = EVERY_CHANGE_IS_READ): Promise<TestApplication> {
  const app = testApplication({ world, policy });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

const openingsIn = (app: Pick<TestApplication, "world">) =>
  readingsIn(app).map(({ brief }) => brief.opening ?? "");

async function feedbackOfRetries(app: TestApplication): Promise<string[]> {
  return (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "StepRetryGranted" ? [body.feedback.kind] : [],
  );
}

describe("the review after a clash that was settled since a review approved the change", () => {
  it("is shown the lines that settling changed, and nothing of what the trunk took in another file", async () => {
    const app = await carryOut(worldWhoseReviewsAnswer([approveThenClash()]));
    const [approved] = await commitsAssessedIn(app);
    const [, afterClash = ""] = openingsIn(app);

    expect(afterClash).toContain(approvedAs(approved));
    expect(afterClash).toContain(
      [
        `\nFile ${FILE_OF_THE_STREAM}`,
        "Only in the approved change:",
        "+the price of attempt 1",
        "Only in the change as it is now:",
        "-the price of the trunk",
        "+the price of attempt 2",
        `See the approved change whole with: git diff main...${approved}`,
        "See the change as it is now whole with: git diff main...HEAD\n",
      ].join("\n"),
    );
    expect(app.world.memory.trunkFile(FILE_OF_THE_TRUNK_ALONE)).toBeDefined();
    expect(afterClash).not.toContain(FILE_OF_THE_TRUNK_ALONE);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("asks for no more of the difference than a brief may show", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash()]);
    const compare = world.compareWithApprovedChange;
    const asked: CommitsToCompare[] = [];
    world.compareWithApprovedChange = (project, commits) => {
      asked.push(commits);
      return compare(project, commits);
    };
    const [approved, present] = await commitsAssessedIn(await carryOut(world));

    expect(asked).toEqual([{ approved, present, maxChars: MAX_DIFFERENCE_SHOWN_CHARS }]);
  });

  it("compares with the last approval after two clashes in a row", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash(), approveThenClash("a second price\n")]);
    const app = await carryOut(world, PolicySchema.parse({ ...EVERY_CHANGE_IS_READ, maxAttemptsPerStep: 3 }));
    const [first, second] = await commitsAssessedIn(app);
    const [, , afterSecondClash] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["conflict", "conflict"]);
    expect(first).not.toBe(second);
    expect(afterSecondClash).toContain(approvedAs(second));
    expect(afterSecondClash).not.toContain(first);
  });

  it("starts the rounds of review anew", async () => {
    const app = await carryOut(worldWhoseReviewsAnswer([reject, approveThenClash(), reject]));

    expect(readingsIn(app).map(({ attempt }) => attempt)).toEqual([1, 2, 1, 2]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is followed by one that is told its findings, when it rejects the change", async () => {
    const app = await carryOut(worldWhoseReviewsAnswer([approveThenClash(), reject]));
    const [, , afterRejection] = openingsIn(app);

    expect(afterRejection).toContain(READING_OF_FINDINGS);
    expect(afterRejection).toContain(`1. ${priceRounded.path}: ${priceRounded.problem}`);
    expect(afterRejection).not.toContain("A review approved it");
  });

  it("is the same reading when it is asked again after an answer that could not be used, with the reason", async () => {
    const why = "The reviewer said nothing.";
    const app = await carryOut(
      worldWhoseReviewsAnswer([approveThenClash(), () => ({ kind: "failed", why })]),
    );
    const [, afterClash = "", askedAgain = ""] = openingsIn(app);

    expect(afterClash).toContain("A review approved it");
    expect(askedAgain).toBe(
      `${afterClash}\n\nAn earlier answer to this review could not be used. It was refused because: ${why}\nAnswer with a verdict that fits the schema that is asked: approve with no findings, or reject with one finding for each problem.`,
    );
  });

  it("is given the same brief when its process died and the trunk moved before it was asked again", async () => {
    const world = () => {
      const forgetful = worldWhoseReviewsAnswer([approveThenClash()]);
      forgetful.remembers = false;
      return forgetful;
    };
    const calls = await callsIn(
      testApplication({ world: world(), policy: EVERY_CHANGE_IS_READ }),
      async (app) => {
        await plan(app, stream, oneStep);
        await runUntilIdle(app);
      },
    );
    const callsAfterTheReviewer = 1 + CALLS_FROM_THE_TRUNK_ON;
    const parts = { store: new MemoryStore(), world: world(), policy: EVERY_CHANGE_IS_READ };
    const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), {
      atCall: calls - callsAfterTheReviewer,
      moment: "after",
    });
    await plan(dying.app, stream, oneStep);
    await Promise.race([runUntilIdle(dying.app), dying.died]);
    await dying.atRest();
    expect(readingsIn(parts)).toHaveLength(2);

    clashOnTrunk(parts.world, "a price that came while boros was dead\n");
    await runUntilIdle(testApplication({ ...parts, ids: sequentialIds("second") }));
    const [, before, again] = readingsIn(parts);
    expect(before?.brief.opening).toContain("A review approved it");
    expect(again?.run).toEqual(before?.run);
    expect(again?.brief).toEqual(before?.brief);
  });
});

describe("a review that reads the whole change, though a review or a clash came before it", () => {
  it("is that of a change that no review approved", async () => {
    const routes = { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } };
    const world = worldWhoseReviewsAnswer([]);
    let assessed = 0;
    world.onChange = () => ({ paths: [++assessed === 1 ? "src/model.ts" : "package.json"], lines: 12 });
    let offered = 0;
    world.onIntegrate = () => (offered++ === 0 ? { kind: "conflict" } : undefined);
    const app = await carryOut(world, PolicySchema.parse({ ...TEST_POLICY, routes }));

    expect(await feedbackOfRetries(app)).toEqual(["conflict"]);
    expect(openingsIn(app)).toEqual([expect.stringContaining(FIRST_READING)]);
    expect(openingsIn(app)[0]).toMatch(
      new RegExp(`with one finding for each problem: only the first ${MAX_FINDINGS} are kept\\.$`),
    );
  });

  it("is that of a change planned again after the approval", async () => {
    const againstPlan = { ...priceRounded, stepAgainstRule: 1 };
    const app = await carryOut(
      worldWhoseReviewsAnswer([approveThenClash(), () => ({ verdict: "reject", findings: [againstPlan] })]),
    );
    const [, afterClash, afterPlan] = openingsIn(app);

    expect((await historyOf(app, stream)).map(({ body }) => body.type)).toContain("StreamReplanned");
    expect(afterClash).toContain("A review approved it");
    expect(afterPlan).toContain(FIRST_READING);
    expect(afterPlan).not.toContain("A review approved it");
  });

  it("is that of a change that changes no file once the clash is settled", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash()]);
    let assessed = 0;
    world.onChange = () =>
      ++assessed === 1 ? { paths: [FILE_OF_THE_STREAM], lines: 1 } : { paths: [], lines: 0 };
    const app = await carryOut(world);
    const [, afterClash] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["conflict"]);
    expect(afterClash).toContain(FIRST_READING);
    expect(afterClash).toContain("This stream changed no file, so the diff is empty.");
    expect(afterClash).not.toContain("A review approved it");
  });

  it("is that of a change whose approved commit is not found, word for word the first one", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash()]);
    world.compareWithApprovedChange = async () => undefined;
    const app = await carryOut(world);
    const [first, afterClash] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["conflict"]);
    expect(first).toContain(FIRST_READING);
    expect(afterClash).toBe(first);
  });

  it("is that of a change that its gates refused on a newer trunk with no clash, word for word the first one", async () => {
    const world = worldWhoseReviewsAnswer([
      () => {
        world.memory.repository.land(FILE_OF_THE_TRUNK_ALONE, "open late\n");
        return APPROVED;
      },
    ]);
    const isRepaired = () => world.requests.filter(({ purpose }) => purpose === "implement").length > 1;
    world.onGate = () =>
      readingsIn({ world }).length === 1 && !isRepaired()
        ? { kind: "refused", printed: "The hours do not fit the price." }
        : { kind: "passed" };
    const app = await carryOut(world);
    const [first, afterRefusal] = openingsIn(app);

    expect(await feedbackOfRetries(app)).toEqual(["broken_after_rebase"]);
    expect(first).toContain(FIRST_READING);
    expect(afterRefusal).toBe(first);
  });
});
