import {
  MAX_ASSUMPTIONS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_GATE_DETAIL_CHARS,
  MAX_GATE_NAME_CHARS,
  MAX_STEPS,
  MAX_SUMMARY_CHARS,
  PolicySchema,
} from "@boros/kernel";
import { atItsLimits, filled, fullPlanOf } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { MAX_REVIEW_NOTE_CHARS, MAX_REVIEW_NOTES, ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { BriefSchema, RunRequestSchema } from "./run-contract.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { open, statusOf, stream } from "./testing/requests.ts";

const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

const INTENT = filled("Sell books.", 2_000);
const GUIDANCE = filled("Leave style to the linter.", 5_000);
const NO_VERDICT = filled("The reviewer said nothing.", MAX_SUMMARY_CHARS);
const REFUSAL = { kind: "failed", detail: filled("FAIL store.test.ts", MAX_GATE_DETAIL_CHARS) } as const;

const assumptions = Array.from({ length: MAX_ASSUMPTIONS }, (_, index) =>
  filled(`Assumption ${index}.`, MAX_SUMMARY_CHARS),
);
const findings = Array.from({ length: MAX_FINDINGS }, (_, index) => ({
  path: filled(`src/model-${index}.ts`, MAX_FINDING_PATH_CHARS),
  line: 12,
  problem: filled(`Problem ${index}.`, MAX_FINDING_CHARS),
  evidence: filled(`Evidence ${index}.`, MAX_FINDING_CHARS),
}));
const gates = Array.from({ length: 12 }, (_, index) => ({
  name: filled(`gate-${index}-`, MAX_GATE_NAME_CHARS),
  command: ["run-the-tests"],
}));
const reviewNotes = Array.from({ length: MAX_REVIEW_NOTES }, (_, index) =>
  filled(`Review note ${index}.`, MAX_REVIEW_NOTE_CHARS),
);
const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  gates,
  reviewNotes,
  trunk: filled("main", 200),
});
const [flakyGate = ""] = gates.map((gate) => gate.name);

function changeOfManyJudges() {
  const test = "src/model.test.ts";
  const change = { paths: ["package.json", test], lines: 12, tookFrom: [test] };
  const full = atItsLimits({ type: "ReportChange", ask: 1, change });
  return full.type === "ReportChange" ? full.change : change;
}

async function lastReviewRequestAtEveryLimit() {
  const tested = testApplication({ policy: withReviewer, project });
  const app = { ...tested, skills: { ...tested.skills, review: GUIDANCE } };
  app.world.onPlan = () => ({ steps: fullPlanOf(MAX_STEPS), assumptions });
  app.world.onChange = changeOfManyJudges;
  app.world.onGates = () =>
    app.world.rounds.length % 2 === 1 ? { ...REFUSAL, gate: flakyGate } : { kind: "passed" };
  let reviews = 0;
  app.world.onReview = () => {
    reviews += 1;
    if (reviews === 1) return { verdict: "reject", findings };
    return reviews === 2 ? { kind: "failed", why: NO_VERDICT } : { verdict: "approve", findings: [] };
  };
  await open(app, stream, INTENT);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return app.world.requests.findLast((request) => request.purpose === "review");
}

describe("the largest brief of a review", () => {
  it("parses as a run request with every part of it as long as it may be", async () => {
    const request = await lastReviewRequestAtEveryLimit();
    const opening = request?.brief.opening ?? "";

    const { paths, tookFrom = [] } = changeOfManyJudges();
    const shownOfSteps = fullPlanOf(MAX_STEPS).map(
      ({ title, instructions }) =>
        `${title}\n${instructions.slice(0, 1_000)}\n[The rest of what this step asked, 19000 more characters,`,
    );
    const parts = [
      INTENT,
      ...shownOfSteps,
      ...assumptions,
      `git diff ${project.trunk}...HEAD`,
      ...gates.map((gate) => gate.name),
      `The check ${flakyGate} refused this change once`,
      REFUSAL.detail,
      ...[...paths.slice(0, 20), ...tookFrom.slice(0, 20)].map((path) => `- ${path}\n`),
      GUIDANCE,
      ...reviewNotes.map((note) => `- ${note}\n`),
      ...findings.flatMap(({ path, problem, evidence }) => [`${path}:12: ${problem}`, evidence]),
      `It was refused because: ${NO_VERDICT}`,
    ];
    expect(parts.filter((part) => !opening.includes(part))).toEqual([]);
    expect(BriefSchema.safeParse(request?.brief).error).toBeUndefined();
    expect(RunRequestSchema.safeParse(request).data).toEqual(request);
  });
});
