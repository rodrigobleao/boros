import { MAX_FINDINGS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ReviewVerdict } from "../../agent/run-contract.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

const EVERY_CHANGE_IS_REVIEWED = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });

const problem = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};
const deletedComment = {
  path: "src/store.ts",
  problem: "The comment on why the lock is taken twice was deleted.",
  evidence: "The diff removes it.",
};
const keptReason = { ...deletedComment, reasonKeptIn: "src/store.test.ts" };

async function mergeAfterFirstReview(first: ReviewVerdict) {
  const app = testApplication({ policy: EVERY_CHANGE_IS_REVIEWED });
  app.world.onReview = ({ attempt }) => (attempt === 1 ? first : { verdict: "approve", findings: [] });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  const events = (await historyOf(app, stream)).map(({ body }) => body);
  return {
    reviews: events.filter(({ type }) => type.startsWith("Review")),
    runs: app.world.requests.filter(({ purpose }) => purpose === "implement"),
  };
}

describe("a comment that the change deleted, in what a reviewer answers", () => {
  it.each(["reject", "approve"] as const)(
    "is no problem when its reason is kept: a verdict to %s that lists nothing else approves the change",
    async (verdict) => {
      const { reviews, runs } = await mergeAfterFirstReview({ verdict, findings: [keptReason, keptReason] });

      expect(reviews).toEqual([expect.objectContaining({ type: "ReviewPassed", round: 1 })]);
      expect(runs).toHaveLength(1);
    },
  );

  it("is left out when its reason is kept, however many there are, and the real problem alone goes back", async () => {
    const findings = [...Array.from({ length: MAX_FINDINGS }, () => keptReason), problem];
    const { reviews, runs } = await mergeAfterFirstReview({ verdict: "reject", findings });

    expect(reviews.map(({ type }) => type)).toEqual(["ReviewRejected", "ReviewPassed"]);
    expect(reviews[0]).toMatchObject({ findings: [problem] });
    expect(runs).toHaveLength(2);
    expect(runs[1]?.brief.opening).toContain(problem.problem);
    expect(runs[1]?.brief.opening).not.toContain(deletedComment.problem);
  });

  it("takes no place among the problems that are kept, and those past the limit are cut without losing the review", async () => {
    const problems = Array.from({ length: MAX_FINDINGS + 1 }, (_, index) => ({
      ...problem,
      line: index + 1,
    }));
    const { reviews } = await mergeAfterFirstReview({
      verdict: "reject",
      findings: [keptReason, ...problems],
    });

    expect(reviews.map(({ type }) => type)).toEqual(["ReviewRejected", "ReviewPassed"]);
    expect(reviews[0]).toMatchObject({ findings: problems.slice(0, MAX_FINDINGS) });
  });

  it.each([
    ["names no place", deletedComment],
    ["names a blank one", { ...deletedComment, reasonKeptIn: " " }],
  ])("goes back as any problem does when its finding %s, since its reason is lost", async (_what, lost) => {
    const { reviews, runs } = await mergeAfterFirstReview({ verdict: "reject", findings: [lost] });

    expect(reviews.map(({ type }) => type)).toEqual(["ReviewRejected", "ReviewPassed"]);
    expect(reviews[0]).toMatchObject({ findings: [deletedComment] });
    expect(runs[1]?.brief.opening).toContain(deletedComment.problem);
  });
});
