import { type GateOutcome, type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import type { FakeEnding } from "../../testing/endings.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import type { RunRequest } from "../run-contract.ts";

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});
const rescue = { runtime: "fake", model: "the-strongest" };
const withRescue = PolicySchema.parse({
  ...withReviewer,
  maxAttemptsPerStep: 1,
  routes: { ...withReviewer.routes, rescue },
});

const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};
const TIME_RAN_OUT = "The run reached its time limit.";
const FINDING_TOLD = [
  "1. src/model.ts:12: The price is rounded before the discount is applied.",
  "   What shows it: priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
].join("\n");
const FIX_EACH =
  "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.";

async function rejectedThenAnsweredAs(
  policy: Policy,
  answer: FakeEnding,
  onGates?: (runs: number) => GateOutcome,
): Promise<{ app: TestApplication; retry: RunRequest | undefined }> {
  const app = testApplication({ policy });
  app.world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
  let reviews = 0;
  app.world.onReview = () =>
    ++reviews === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
  let runs = 0;
  app.world.onRun = () => (++runs === 2 ? answer : { kind: "succeeded", summary: "done" });
  if (onGates) app.world.onGates = () => onGates(runs);
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const retry = app.world.requests.filter((request) => request.purpose === "implement")[2];
  return { app, retry };
}

function expectToldTheReview(retry: RunRequest | undefined, stopped: string): void {
  for (const text of [retry?.brief.opening, retry?.brief.followUp]) {
    expect(text).toContain(stopped);
    expect(text).toContain(
      `was answering a review of the work in this folder, which found these problems:\n${FINDING_TOLD}`,
    );
    expect(text).toContain(`against what is here.\n${FIX_EACH}`);
  }
}

describe("a run that answers a review and does not finish", () => {
  it("is followed by a retry that is told the findings, next to what the failed run said", async () => {
    const { app, retry } = await rejectedThenAnsweredAs(withReviewer, { kind: "failed", why: TIME_RAN_OUT });

    expect(retry?.attempt).toBe(2);
    expectToldTheReview(retry, TIME_RAN_OUT);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is followed by a rescue that is told the findings, when the policy names one", async () => {
    const { app, retry } = await rejectedThenAnsweredAs(withRescue, { kind: "failed", why: TIME_RAN_OUT });

    expect(retry?.route).toEqual(rescue);
    expectToldTheReview(retry, TIME_RAN_OUT);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is followed by a retry that is told the findings, when a gate refused the answer", async () => {
    const refused: GateOutcome = { kind: "failed", gate: "tests", detail: "1 test failed" };
    const { app, retry } = await rejectedThenAnsweredAs(
      withReviewer,
      { kind: "succeeded", summary: "done" },
      (runs) => (runs === 2 ? refused : { kind: "passed" }),
    );

    expectToldTheReview(retry, "1 test failed");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
