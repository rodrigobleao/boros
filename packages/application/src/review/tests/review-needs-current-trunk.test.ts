import { type Effect, type Finding, MAX_FINDING_CHARS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  REVIEW_VERDICT_JSON_SCHEMA,
  type ReviewVerdict,
  ReviewVerdictSchema,
} from "../../agent/run-contract.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import { type ReviewBriefInput, reviewBriefOf } from "../review-brief.ts";

const EVERY_CHANGE_IS_REVIEWED = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });

const missingInTheTable = {
  path: "docs/routes.md",
  line: 8,
  problem: "The table of routes does not name the route of refunds.",
  evidence: "main holds src/routes/refunds.ts since this change started.",
};
const inTheWork = {
  path: "src/model.ts",
  problem: "The price is rounded too early.",
  evidence: "priceOf(10.05, 0.5) gives 5.03.",
};

type RunEffect = Extract<Effect, { kind: "ExecuteRun" }>;

async function mergeAfterFirstReview(findings: ReviewVerdict["findings"]) {
  const app = testApplication({ policy: EVERY_CHANGE_IS_REVIEWED });
  app.world.onReview = ({ attempt }) =>
    attempt === 1 ? { verdict: "reject", findings } : { verdict: "approve", findings: [] };
  const runs: RunEffect[] = [];
  const { onRun } = app.world;
  app.world.onRun = async (request) => {
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    runs.push(...pending.flatMap(({ effect }) => (effect.kind === "ExecuteRun" ? [effect] : [])));
    return onRun(request);
  };
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  const events = (await historyOf(app, stream)).map(({ body }) => body);
  return { events, runs, log: app.world.log };
}

function findingsOnTheirWay({ events, runs }: Awaited<ReturnType<typeof mergeAfterFirstReview>>) {
  const rejection = events.find(({ type }) => type === "ReviewRejected");
  const feedback = runs.at(-1)?.continues?.feedback;
  return {
    inTheLog: rejection?.type === "ReviewRejected" ? rejection.findings : [],
    toldToTheNextRun: feedback?.kind === "review_rejected" ? feedback.findings : [],
  };
}

describe("a finding of a review whose repair needs the trunk as it is now", () => {
  it("says so in the log and to the run that comes next, and the finding beside it does not", async () => {
    const merged = await mergeAfterFirstReview([
      { ...missingInTheTable, needsCurrentTrunk: true },
      inTheWork,
    ]);

    const findings = [{ ...missingInTheTable, needsCurrentTrunk: true }, inTheWork];
    expect(findingsOnTheirWay(merged)).toStrictEqual({ inTheLog: findings, toldToTheNextRun: findings });
  });

  it.each([
    ["false", { needsCurrentTrunk: false }],
    ["left out", {}],
  ])("is one like any other when the reviewer has the field %s", async (_what, field) => {
    const merged = await mergeAfterFirstReview([{ ...missingInTheTable, ...field }]);

    const findings = [missingInTheTable];
    expect(findingsOnTheirWay(merged)).toStrictEqual({ inTheLog: findings, toldToTheNextRun: findings });
  });

  it("keeps the field when its words are cut to their size, and beside the step that it is against", async () => {
    const problem = "p".repeat(MAX_FINDING_CHARS + 1);
    const { events } = await mergeAfterFirstReview([
      { ...missingInTheTable, problem, needsCurrentTrunk: true, stepAgainstRule: 2 },
    ]);

    expect(events.find(({ type }) => type === "ReviewRejected")).toMatchObject({
      findings: [{ path: "docs/routes.md", againstStep: 1, needsCurrentTrunk: true }],
    });
  });

  it("sends the work back as any other does: one refusal, one more run, and one more review", async () => {
    const withTheField = await mergeAfterFirstReview([{ ...missingInTheTable, needsCurrentTrunk: true }]);
    const withoutIt = await mergeAfterFirstReview([missingInTheTable]);

    const rounds = [
      "review stream-1 round 1",
      "run stream-1 step 1 attempt 1",
      "review stream-1 round 2",
      "merge stream-1",
    ];
    for (const { log } of [withTheField, withoutIt]) {
      const afterTheSteps = log.slice(log.indexOf("review stream-1 round 1"));
      expect(afterTheSteps.filter((line) => /^(run|review|merge|replan)/.test(line))).toEqual(rounds);
    }
    expect(withTheField.events.map(({ type }) => type)).toEqual(withoutIt.events.map(({ type }) => type));
  });
});

describe("the field of a finding for the trunk as it is now, as a reviewer answers it", () => {
  const isRead = (needsCurrentTrunk: unknown) =>
    ReviewVerdictSchema.safeParse({
      verdict: "reject",
      findings: [{ ...missingInTheTable, needsCurrentTrunk }],
    }).success;

  it("is a yes or no that a finding may leave out", () => {
    expect([true, false, undefined].map(isRead)).toEqual([true, true, true]);
    expect(["true", 1, null].map(isRead)).toEqual([false, false, false]);
    const { properties, required } = REVIEW_VERDICT_JSON_SCHEMA;
    expect(properties.findings.items.required).toEqual(["path", "problem", "evidence"]);
    expect(required).toEqual(["verdict", "findings"]);
  });

  it("is asked for in the words of the brief: when to fill it, what it is for, and to leave it out otherwise", () => {
    expect(REVIEW_VERDICT_JSON_SCHEMA.properties.findings.items.properties.needsCurrentTrunk).toEqual({
      type: "boolean",
      description:
        "Only for a problem whose repair needs something that the trunk holds now and the commit this change started from does not, such as a file that entered since: true. boros puts the work on the trunk as it is now only when a finding says so. Leave it out for every other problem",
    });
  });
});

describe("the brief of a review, on a repair that needs the trunk as it is now", () => {
  const change: ReviewBriefInput = {
    intent: "Sell books.",
    steps: twoSteps,
    tier: "T2",
    trunk: "main",
    gates: [],
    guidance: "Leave style to the linter.",
  };
  const earlier: Finding[] = [inTheWork];
  const WHEN_THE_REPAIR_NEEDS_IT =
    "The trunk may hold something now that the commit this change started from does not. When the repair of a problem needs it, as when a table of the change has to name a file that entered the trunk since, fill the field `needsCurrentTrunk` of its finding with true, and leave that field out of every other finding: whoever repairs the work cannot move its branch, and boros puts the work on the trunk as it is now only when a finding says so.";

  it.each([
    ["a first reading", {}],
    ["a later reading", { earlier }],
    ["a change that changes no file", { changedNothing: true }],
    ["a later reading of a change that changes no file", { changedNothing: true, earlier }],
  ])("says once, in %s, when to use the field, when not to, and why", (_what, reading) => {
    const parts = reviewBriefOf({ ...change, ...reading }).split("\n\n");
    expect(parts.filter((part) => part === WHEN_THE_REPAIR_NEEDS_IT)).toHaveLength(1);
  });
});
