import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});

/** A change to what the project depends on, which the usual policy sends to a review. */
const risky = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

describe("an approval that lists findings", () => {
  it("is no verdict: the reviewer is told why and asked again", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = risky;
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { verdict: "approve", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const failed = (await historyOf(app, stream)).find((event) => event.body.type === "ReviewFailed");
    expect(failed?.body).toMatchObject({
      why: "The reviewer ended without the verdict that was asked. What was wrong: findings (An approval lists no findings: answer reject with them, or approve with none).",
    });
    expect(reviews).toBe(2);
    expect(app.world.log.filter((line) => line.startsWith("run"))).toHaveLength(1);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a report of a run that leaves out a field", () => {
  it("fails the run naming the field, and the next attempt is told it", async () => {
    const app = testApplication({});
    let runs = 0;
    app.world.onRun = () =>
      ++runs === 1
        ? { kind: "answered", answer: { status: "done" } }
        : { kind: "succeeded", summary: "Done this time." };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const why =
      "The agent ended without the report that was asked. What was wrong: summary (Invalid input: expected string, received undefined).";
    const failed = (await historyOf(app, stream)).find((event) => event.body.type === "RunFailed");
    expect(failed?.body).toMatchObject({ why });
    expect(app.world.requests[1]?.brief.opening).toContain(why);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
