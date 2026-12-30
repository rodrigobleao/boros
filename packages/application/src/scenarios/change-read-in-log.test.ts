import type { CommitId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project/project.ts";
import { carryOutReview } from "../review/carry-out-review.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, mortal } from "../testing/deaths.ts";
import { APPROVED } from "../testing/endings.ts";
import { type FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import {
  approveWhileFileEntersTrunk,
  PROJECT_WITH_LAST_MUTATION_GATE,
  refuseFirstPriceOnNewerTrunk,
  refusePricesAtLastGate,
  THREE_TRIES_AND_EVERY_CHANGE_IS_READ,
} from "../testing/mended-after-approval.ts";
import { EVERY_CHANGE_IS_READ, FILE_OF_THE_STREAM, priceRounded } from "../testing/newer-trunk.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import {
  approveThenClash,
  changesReadIn,
  commitsAssessedIn,
  readingsIn,
  worldWhoseReviewsAnswer,
} from "../testing/settled-clash.ts";

const WHOLE = { kind: "whole" };
const since = (approved: CommitId | undefined) => ({ kind: "since_approval", approved });
const approve = () => APPROVED;
const reject = () => ({ verdict: "reject" as const, findings: [priceRounded] });
const failToAnswer = () => ({ kind: "failed" as const, why: "The reviewer said nothing." });

async function work(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function carryOut(world: FakeWorld, project: ProjectConfig = TEST_PROJECT): Promise<TestApplication> {
  const app = testApplication({ world, project, policy: THREE_TRIES_AND_EVERY_CHANGE_IS_READ });
  await work(app);
  return app;
}

function changesToldInBriefs(app: TestApplication): unknown[] {
  return readingsIn(app).map(({ brief }) => {
    const approved = /A review approved it, as the commit ([0-9a-f]{40})\./.exec(brief.opening)?.[1];
    return approved === undefined ? WHOLE : { kind: "since_approval", approved };
  });
}

function worldMendedAfterApproval(): FakeWorld {
  const world = worldWhoseReviewsAnswer([approveWhileFileEntersTrunk]);
  refuseFirstPriceOnNewerTrunk(world);
  return world;
}

describe("the reading that the log names for a review", () => {
  it("is the whole change at first, and what differs from the approved commit after its gates refused it on a newer trunk", async () => {
    const app = await carryOut(worldMendedAfterApproval());
    const [approved] = await commitsAssessedIn(app);

    expect(await changesReadIn(app)).toEqual([WHOLE, since(approved)]);
    expect(changesToldInBriefs(app)).toEqual([WHOLE, since(approved)]);
  });

  it("names the last of two approvals after a last gate refused the change twice", async () => {
    const world = worldWhoseReviewsAnswer([]);
    refusePricesAtLastGate(world, [1, 2]);
    const app = await carryOut(world, PROJECT_WITH_LAST_MUTATION_GATE);
    const [first, second] = await commitsAssessedIn(app);

    expect(await changesReadIn(app)).toEqual([WHOLE, since(first), since(second)]);
    expect(changesToldInBriefs(app)).toEqual([WHOLE, since(first), since(second)]);
  });

  it("is what differs from the approved commit after a settled clash, with a verdict or none, and the whole change after a rejection", async () => {
    const app = await carryOut(worldWhoseReviewsAnswer([reject, approveThenClash(), failToAnswer, reject]));
    const [, approved] = await commitsAssessedIn(app);

    expect(await changesReadIn(app)).toEqual([WHOLE, WHOLE, since(approved), since(approved), WHOLE]);
    expect(changesToldInBriefs(app)).toEqual([WHOLE, WHOLE, since(approved), since(approved), WHOLE]);
  });

  it("is the whole change when the approved commit is not found", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash()]);
    world.compareWithApprovedChange = async () => undefined;
    const app = await carryOut(world);

    expect(await changesReadIn(app)).toEqual([WHOLE, WHOLE]);
    expect(changesToldInBriefs(app)).toEqual([WHOLE, WHOLE]);
  });

  it("is the whole change when the change that came back changes no file", async () => {
    const world = worldWhoseReviewsAnswer([approveThenClash()]);
    let assessed = 0;
    world.onChange = () =>
      ++assessed === 1 ? { paths: [FILE_OF_THE_STREAM], lines: 1 } : { paths: [], lines: 0 };
    const app = await carryOut(world);

    expect(await changesReadIn(app)).toEqual([WHOLE, WHOLE]);
    expect(changesToldInBriefs(app)).toEqual([WHOLE, WHOLE]);
  });

  it("names what its reviewer was given when the process died while the reviewer worked and a later one finds its report", async () => {
    const callsAfterTheReviewer = 1 + CALLS_FROM_THE_TRUNK_ON;
    const parts = {
      world: worldMendedAfterApproval(),
      store: new MemoryStore(),
      policy: EVERY_CHANGE_IS_READ,
    };
    const calls = await callsIn(
      testApplication({ world: worldMendedAfterApproval(), policy: EVERY_CHANGE_IS_READ }),
      work,
    );
    const atCall = calls - callsAfterTheReviewer;
    const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), {
      atCall,
      moment: "after",
    });
    await Promise.race([work(dying.app), dying.died]);
    await dying.atRest();
    const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
    expect(readingsIn(survivor)).toHaveLength(2);
    expect(await changesReadIn(survivor)).toEqual([WHOLE]);
    await runUntilIdle(survivor);

    const [approved] = await commitsAssessedIn(survivor);
    expect(readingsIn(survivor)).toHaveLength(2);
    expect(await changesReadIn(survivor)).toEqual([WHOLE, since(approved)]);
    expect(changesToldInBriefs(survivor)).toEqual([WHOLE, since(approved)]);
    expect((await statusOf(survivor, stream)).status).toBe("merged");
  });
});

describe("the report of a review", () => {
  it("names a reading when the review ended, and none when it was put off or its request was called invalid", async () => {
    const putOff = () => ({ kind: "postponed" as const, why: "The quota is used up." });
    const world = worldWhoseReviewsAnswer([putOff]);
    world.remembers = false;
    const app = testApplication({ world, policy: EVERY_CHANGE_IS_READ });
    await work(app);
    const [pending] = await app.store.transaction((tx) => tx.pendingEffects());
    if (pending?.effect.kind !== "ReviewChange") throw new Error("No review is waited for.");
    const { effect } = pending;
    const reportAfter = (answer: ReturnType<FakeWorld["onReview"]>) => {
      world.onReview = () => answer;
      return carryOutReview(app, TEST_PROJECT, pending, effect);
    };

    for (const answer of [approve(), reject(), failToAnswer()]) {
      expect(await reportAfter(answer)).toMatchObject({ type: "ReportReview", changeRead: WHOLE });
    }
    for (const answer of [putOff(), { kind: "invalid_request" as const, why: "no text" }]) {
      const report = await reportAfter(answer);
      expect(report).toMatchObject({ type: "ReportReview", outcome: { kind: answer.kind } });
      expect(report).not.toHaveProperty("changeRead");
    }
  });
});
