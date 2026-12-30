import { MAX_FINDING_CHARS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { DIAGNOSED } from "../../testing/endings.ts";
import { NO_REPLAN_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { PART_OF_BOROS_JSON_SCHEMA } from "../part-of-boros-answer.ts";
import { REVIEW_VERDICT_JSON_SCHEMA } from "../run-contract.ts";

const GATE_FILE = "tools/verify/src/cli.ts";
const NAMED_GATE = { partOfBoros: { kind: "gate", name: GATE_FILE } };
const RECORDED_GATE = { kind: "gate", name: GATE_FILE, paths: [GATE_FILE] };

const UNREADABLE = [
  ["a text", "the gate is wrong"],
  ["nothing at all", null],
  ["a list", [NAMED_GATE.partOfBoros]],
  ["a part of another kind", { kind: "agent", name: GATE_FILE }],
  ["a part with no kind", { name: GATE_FILE }],
  ["a part with no name", { kind: "gate" }],
  ["a name that is no text", { kind: "gate", name: 12 }],
] as const;

const finding = {
  path: "src/model.ts",
  problem: "The promise of the function is written nowhere.",
  evidence: "src/model.ts:12 has no doc comment.",
};

const DIAGNOSED_ONCE = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  maxAttemptsPerStep: 1,
  routes: { ...NO_REPLAN_POLICY.routes, diagnose: { runtime: "fake", model: "the-diagnoser" } },
});
const REVIEWED_ONCE = PolicySchema.parse({ ...NO_REPLAN_POLICY, review: { fromTier: "T0", maxRounds: 1 } });

async function firstReportOf(app: TestApplication, type: string) {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return (await historyOf(app, stream)).find(({ body }) => body.type === type)?.body;
}

function reportOfRunThatAnswers(status: string, rest: object, type: string) {
  const app = testApplication({ policy: NO_REPLAN_POLICY });
  app.world.onRun = () => ({ kind: "answered", answer: { status, summary: "Its words.", ...rest } });
  return firstReportOf(app, type);
}

function reportOfReviewThatFinds(...findings: readonly object[]) {
  const app = testApplication({ policy: REVIEWED_ONCE });
  app.world.onAnswer = () => ({ verdict: "reject", findings });
  return firstReportOf(app, "ReviewRejected");
}

function reportOfDiagnosisThatAnswers(answer: object) {
  const app = testApplication({ policy: DIAGNOSED_ONCE });
  app.world.onRun = () => ({ kind: "failed", why: "It does not build." });
  app.world.onDiagnose = () => answer;
  return firstReportOf(app, "StepDiagnosed");
}

describe.each([
  ["done", "RunSucceeded", { summary: "Its words." }],
  ["blocked", "RunFailed", { why: "Its words." }],
])("a run that answers %s", (status, type, words) => {
  it("reports the part of boros that it names", async () => {
    const report = await reportOfRunThatAnswers(status, NAMED_GATE, type);
    expect(report).toMatchObject({ ...words, partOfBoros: RECORDED_GATE });
  });

  it("reports none when it names none", async () => {
    const report = await reportOfRunThatAnswers(status, {}, type);
    expect(report).toMatchObject(words);
    expect(report).not.toHaveProperty("partOfBoros");
  });

  it.each(UNREADABLE)(
    "is taken for the rest of what it says when it names %s",
    async (_what, partOfBoros) => {
      const report = await reportOfRunThatAnswers(status, { partOfBoros }, type);
      expect(report).toMatchObject(words);
      expect(report).not.toHaveProperty("partOfBoros");
    },
  );
});

describe("a run that answers with another status", () => {
  it.each([
    ["out_of_reach", "RunOutOfReach"],
    ["outside", "RunBlockedOutside"],
  ])("reports %s as before, and not the part that it names", async (status, type) => {
    const report = await reportOfRunThatAnswers(status, NAMED_GATE, type);
    expect(report).toMatchObject({ why: "Its words." });
    expect(report).not.toHaveProperty("partOfBoros");
  });
});

describe("a run that passed its time limit", () => {
  it("has no answer, and so names no part of boros", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onRun = () => ({ kind: "failed", why: "It was stopped.", cause: "time_limit" });
    const report = await firstReportOf(app, "RunPastLimit");
    expect(report).toMatchObject({ why: "It was stopped." });
    expect(report).not.toHaveProperty("partOfBoros");
  });
});

describe("a review", () => {
  it("reports the part of boros in the finding that names it, and in no other", async () => {
    const report = await reportOfReviewThatFinds(finding, { ...finding, ...NAMED_GATE });
    expect(report).toHaveProperty("findings", [finding, { ...finding, partOfBoros: RECORDED_GATE }]);
  });

  it("still reports it when the words of the finding are cut to their size", async () => {
    const problem = "p".repeat(MAX_FINDING_CHARS + 1);
    const report = await reportOfReviewThatFinds({ ...finding, problem, ...NAMED_GATE });
    expect(report).toMatchObject({ findings: [{ path: finding.path, partOfBoros: RECORDED_GATE }] });
  });

  it.each(UNREADABLE)("loses neither its verdict nor a finding that names %s", async (_what, partOfBoros) => {
    const report = await reportOfReviewThatFinds({ ...finding, partOfBoros }, finding);
    expect(report).toHaveProperty("findings", [finding, finding]);
  });
});

describe("a diagnosis", () => {
  it("reports the part of boros that it names", async () => {
    const report = await reportOfDiagnosisThatAnswers({ ...DIAGNOSED, ...NAMED_GATE });
    expect(report).toMatchObject({ ...DIAGNOSED, partOfBoros: RECORDED_GATE });
  });

  it("reports none when it names none", async () => {
    const report = await reportOfDiagnosisThatAnswers(DIAGNOSED);
    expect(report).toMatchObject(DIAGNOSED);
    expect(report).not.toHaveProperty("partOfBoros");
  });

  it.each(UNREADABLE)("keeps its cause, evidence and advice when it names %s", async (_what, partOfBoros) => {
    const report = await reportOfDiagnosisThatAnswers({ ...DIAGNOSED, partOfBoros });
    expect(report).toMatchObject(DIAGNOSED);
    expect(report).not.toHaveProperty("partOfBoros");
  });
});

describe("the field of an answer that names a part of boros", () => {
  const ASKED = {
    type: "object",
    description:
      "Only when what is wrong is in boros itself, the program that gives this work to agents and judges it, and not in the work: the part of boros that would have to change. Fill it only when something you read or ran shows the fault, as when a review asks for what a rule refuses. Leave it out for a fault of the work, of the request or of the project's own code, and when in doubt",
    properties: {
      kind: {
        type: "string",
        enum: ["rule", "brief", "gate", "setup"],
        description:
          "rule for one that refuses what it should not, brief for what boros tells an agent, gate for a check that judges the work, setup for what makes the folder of a run ready",
      },
      name: {
        type: "string",
        description:
          "Which one. For a brief, the kind of work it is for, one of these: review, implement, plan, replan, diagnose, analyze, propose, read_week, research, read_issues. For a rule, a gate or a setup, the path, from the root of the repository of boros, of the file that would have to change",
      },
    },
    required: ["kind", "name"],
    additionalProperties: false,
  };

  it("says when to fill it and when to leave it out, and how each kind of part is named", () => {
    expect(PART_OF_BOROS_JSON_SCHEMA).toEqual(ASKED);
  });

  it("is asked in each finding of a review, which may leave it out", () => {
    const { properties, required } = REVIEW_VERDICT_JSON_SCHEMA.properties.findings.items;
    expect(properties.partOfBoros).toEqual(ASKED);
    expect(required).not.toContain("partOfBoros");
  });
});
