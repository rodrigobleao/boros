import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { type ReviewBriefInput, reviewBriefOf } from "../review-brief.ts";

const change: ReviewBriefInput = {
  intent: "Sell books.",
  steps: [{ title: "Add the model", instructions: "Keep the price in cents." }],
  tier: "T2",
  trunk: "main",
  gates: [],
  guidance: "Leave style to the linter.\n",
};

const HEADING = "What this project asks of a review:";
const NOTES = ["A price is kept in cents, never in a float.", "Every route of the API has a test."];
const SHOWN = `${HEADING}\n- A price is kept in cents, never in a float.\n- Every route of the API has a test.`;
const ANSWER = "Answer approve when you found no problem that has evidence.";
const finding = {
  path: "src/model.ts",
  line: 3,
  problem: "The price is a float.",
  evidence: "new Book(9.99) is taken.",
};

describe("the sentences of a project in the brief of a review", () => {
  it("are shown word for word, in their order, right after boros's text and before how to answer", () => {
    const brief = reviewBriefOf({ ...change, reviewNotes: NOTES });
    expect(brief).toContain(`Leave style to the linter.\n\n${SHOWN}\n\n${ANSWER}`);
  });

  it("are shown after boros's text and before the earlier findings, in a second reading", () => {
    const brief = reviewBriefOf({ ...change, reviewNotes: NOTES, earlier: [finding] });
    expect(brief).toContain(
      `Leave style to the linter.\n\n${SHOWN}\n\nThe earlier review found these problems:\n1. src/model.ts:3: The price is a float.`,
    );
  });

  it("are shown after boros's text and before how to answer, for a change that changes no file", () => {
    const brief = reviewBriefOf({ ...change, reviewNotes: NOTES, changedNothing: true });
    expect(brief).toContain(`Leave style to the linter.\n\n${SHOWN}\n\nAnswer approve only when`);
  });

  it("leave no line and no empty part for a project that has none", () => {
    for (const brief of [reviewBriefOf(change), reviewBriefOf({ ...change, reviewNotes: [] })]) {
      expect(brief).not.toContain(HEADING);
      expect(brief).toContain(`Leave style to the linter.\n\n${ANSWER}`);
    }
  });
});

const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

async function reviewOfProject(project: unknown) {
  const app = testApplication({ policy: withReviewer, project: ProjectConfigSchema.parse(project) });
  app.world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return app.world.requests.find((request) => request.purpose === "review");
}

describe("the reviewer of a project", () => {
  it("is asked with the sentences of the project in its brief, when it has some", async () => {
    const review = await reviewOfProject({ ...TEST_PROJECT, reviewNotes: NOTES });
    expect(review?.brief.opening).toContain(SHOWN);
  });

  it("is told nothing of them when the project has none", async () => {
    const review = await reviewOfProject(TEST_PROJECT);
    expect(review?.brief.opening).toContain("Its risk tier is");
    expect(review?.brief.opening).not.toContain(HEADING);
  });
});
