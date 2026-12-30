import {
  MAX_ASSUMPTIONS,
  MAX_CHANGED_PATH_CHARS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_GATE_NAME_CHARS,
  MAX_INTENT_CHARS,
  MAX_NAMED_OUTSIDE_PATHS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_STEPS,
  MAX_SUMMARY_CHARS,
  NO_USAGE,
  PolicySchema,
} from "@boros/kernel";
import { atItsLimits, filled, fullPlanOf } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { BriefSchema, MAX_BRIEF_CHARS, RunRequestSchema } from "../../agent/run-contract.ts";
import { MAX_DESIGN_NOTE_NAME_CHARS, MAX_DESIGN_NOTES_NAMED } from "../../briefs/design-notes.ts";
import { handleCommand } from "../../log/handle-command.ts";
import { MAX_REVIEW_NOTE_CHARS, MAX_REVIEW_NOTES, ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { DONE } from "../../testing/endings.ts";
import {
  type FakeWorld,
  NO_REPLAN_POLICY,
  TEST_POLICY,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { fromOwner, open, statusOf, stream } from "../../testing/requests.ts";
import { MAX_DIFFERENCE_SHOWN_CHARS } from "../change-since-approval-told.ts";

const NOTE_LIMIT_CHARS = 1_000;
const NOTES_WITH_ROOM = 60;
const NOTES_LEFT_OUT = 2;
const MOST_JUDGES_NAMED_IN_A_LIST = 100;
const LINES_OF_A_LARGE_RUN = 120;

const withReviewer = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
  maxDesignNoteChars: NOTE_LIMIT_CHARS,
});

const notesInIntent = Array.from({ length: MAX_DESIGN_NOTES_NAMED + NOTES_LEFT_OUT }, (_, index) => {
  const name = filled(`note-${index}-`, MAX_DESIGN_NOTE_NAME_CHARS - ".md".length);
  return `docs/design/${name}.md`;
});
const notesNamed = notesInIntent.slice(0, MAX_DESIGN_NOTES_NAMED);
const wordsOfNote = (path: string) => filled(`The words of ${path}.`, NOTE_LIMIT_CHARS + 1);
const notesShown = notesNamed
  .slice(0, NOTES_WITH_ROOM)
  .map(
    (path) =>
      `as the trunk holds it: ${path}\n${wordsOfNote(path).slice(0, NOTE_LIMIT_CHARS)}\n[This design note is longer than what a brief joins, so it was cut here. The rest of it is in the file ${path}.]\n\n`,
  );
const notesWithNoRoom = notesNamed
  .slice(NOTES_WITH_ROOM)
  .map((path) => `this brief has no room for. Read it in the file: ${path}\n\n`);

const NOTES_NOT_LISTED = `Design notes that the request names too and this brief has no room to list: ${NOTES_LEFT_OUT}.`;
const INTENT = filled(`${notesInIntent.join(" ")} `, MAX_INTENT_CHARS);
const GUIDANCE = filled("Leave style to the linter.", 5_000);
const COMMENT_RULE = filled("No comments but the kinds a program reads.", 1_500);
const NO_VERDICT = filled("The reviewer said nothing.", MAX_SUMMARY_CHARS);
const REFUSAL = {
  kind: "failed",
  detail: filled("FAIL store.test.ts", MAX_REMOTE_REFUSAL_DETAIL_CHARS),
} as const;

const assumptions = Array.from({ length: MAX_ASSUMPTIONS }, (_, index) =>
  filled(`Assumption ${index}.`, MAX_SUMMARY_CHARS),
);
const findings = Array.from({ length: MAX_FINDINGS }, (_, index) => ({
  path: filled(`src/model-${index}.ts`, MAX_FINDING_PATH_CHARS),
  line: 12,
  problem: filled(`Problem ${index}.`, MAX_FINDING_CHARS),
  evidence: filled(`Evidence ${index}.`, MAX_FINDING_CHARS),
  stepAgainstRule: MAX_STEPS,
  needsCurrentTrunk: true,
}));
const gates = Array.from({ length: 12 }, (_, index) => ({
  name: filled(`gate-${index}-`, MAX_GATE_NAME_CHARS),
  command: ["run-the-tests"],
}));
const reviewNotes = Array.from({ length: MAX_REVIEW_NOTES }, (_, index) =>
  filled(`Review note ${index}.`, MAX_REVIEW_NOTE_CHARS),
);
const project = ProjectConfigSchema.parse({
  ...PROJECT_CHECKED_ONCE_WHOLE,
  gates,
  reviewNotes,
  trunk: filled("main", 200),
});
const [flakyGate = ""] = gates.map((gate) => gate.name);

const stepsWithPaths = fullPlanOf(MAX_STEPS).map((step) => ({ ...step, paths: ["packages/api/**"] }));
const pathsOutsideOf = (chars: number) =>
  Array.from({ length: MAX_NAMED_OUTSIDE_PATHS + 1 }, (_, index) => filled(`src/outside-${index}-`, chars));
const pathsOutside = pathsOutsideOf(MAX_CHANGED_PATH_CHARS);

async function openWithStepsThatNamePaths(app: TestApplication) {
  await open(app, stream, INTENT);
  await app.store.transaction(async (tx) => {
    await handleCommand(app, tx, fromOwner("start"), stream, { type: "StartWork" });
    const outcome = { kind: "planned" as const, plan: stepsWithPaths, assumptions };
    const report = { type: "ReportPlan" as const, ask: 1, outcome, usage: NO_USAGE };
    const [planning] = await tx.pendingEffects();
    await handleCommand(app, tx, fromOwner("planned"), stream, report);
    if (planning) await tx.completeEffect(planning.id);
  });
}

function changeOfManyJudges() {
  const test = "src/model.test.ts";
  const change = { paths: ["package.json", test], lines: 12, tookFrom: [test] };
  const full = atItsLimits({ type: "ReportChange", ask: 1, change });
  return full.type === "ReportChange" ? full.change : change;
}

type ReviewsBeforeTheLast = (app: TestApplication, reading: number) => ReturnType<FakeWorld["onReview"]>;

const rejectThenGiveNoVerdict: ReviewsBeforeTheLast = (_, reading) =>
  reading === 1 ? { verdict: "reject", findings } : { kind: "failed", why: NO_VERDICT };

const clashThenGiveNoVerdict: ReviewsBeforeTheLast = ({ world }, reading) => {
  if (reading === 2) return { kind: "failed", why: NO_VERDICT };
  world.memory.repository.land("prices.txt", "written by the trunk");
  return { verdict: "approve", findings: [] };
};

const comeBackThenGiveNoVerdict: ReviewsBeforeTheLast = ({ world }, reading) => {
  if (reading === 2) return { kind: "failed", why: NO_VERDICT };
  world.memory.repository.land("hours.txt", "written by the trunk");
  const asked = world.requests.length;
  world.onGate = () =>
    world.requests.length === asked ? { kind: "refused", printed: "no" } : { kind: "passed" };
  return { verdict: "approve", findings: [] };
};

const linesWrittenBy = (run: number) =>
  Array.from({ length: LINES_OF_A_LARGE_RUN }, (_, line) => filled(`run ${run}, line ${line} `, 100)).join(
    "\n",
  );

async function lastReviewRequestAtEveryLimit(
  changedOutside = pathsOutside,
  answerBeforeTheLast = rejectThenGiveNoVerdict,
) {
  const checks = new ChecksWithTrunkReadApart();
  const tested = testApplication({ policy: withReviewer, project, checks });
  const app = { ...tested, skills: { ...tested.skills, review: GUIDANCE } };
  app.world.pathsChangedBySeal = async () => changedOutside;
  app.world.onChange = changeOfManyJudges;
  app.world.memory.repository.land("AGENTS.md", `${COMMENT_RULE}${"x".repeat(100_000)}`);
  for (const path of notesInIntent) app.world.memory.repository.land(path, wordsOfNote(path));
  app.world.onRun = ({ workspace: { path } }) => {
    app.world.memory.write(path, "prices.txt", linesWrittenBy(app.world.requests.length));
    return DONE;
  };
  checks.onChecks = () =>
    checks.judged.length % 2 === 1 ? { ...REFUSAL, gate: flakyGate } : { kind: "passed" };
  let reviews = 0;
  app.world.onReview = () => {
    reviews += 1;
    return reviews <= 2 ? answerBeforeTheLast(app, reviews) : { verdict: "approve", findings: [] };
  };
  await openWithStepsThatNamePaths(app);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return app.world.requests.findLast((request) => request.purpose === "review");
}

async function expectLongestDifferenceToParse(answers: ReviewsBeforeTheLast, whatCameSince: string) {
  const request = await lastReviewRequestAtEveryLimit(pathsOutsideOf(50), answers);

  const opening = request?.brief.opening ?? "";
  const difference = opening.slice(
    opening.indexOf("File prices.txt\n"),
    opening.indexOf("\n[This is not all that differs: the rest was cut here."),
  );
  expect(opening).toContain(whatCameSince);
  expect(difference.length).toBeGreaterThan(MAX_DIFFERENCE_SHOWN_CHARS * 0.8);
  expect(difference.length).toBeLessThanOrEqual(MAX_DIFFERENCE_SHOWN_CHARS);
  expect(opening).toContain(`It was refused because: ${NO_VERDICT}`);
  expect([...notesShown, ...notesWithNoRoom].filter((note) => !opening.includes(note))).toEqual([]);
  expect(BriefSchema.safeParse(request?.brief).error).toBeUndefined();
  expect(RunRequestSchema.safeParse(request).data).toEqual(request);
  expect(opening.length + MAX_DIFFERENCE_SHOWN_CHARS - difference.length).toBeLessThan(MAX_BRIEF_CHARS);
}

describe("the largest brief of a review", () => {
  it("parses as a run request with every part of it as long as it may be", async () => {
    const request = await lastReviewRequestAtEveryLimit();
    const opening = request?.brief.opening ?? "";

    const { paths, tookFrom = [] } = changeOfManyJudges();
    const checksNamed = paths.slice(0, MOST_JUDGES_NAMED_IN_A_LIST);
    const testsNamed = tookFrom.slice(0, MOST_JUDGES_NAMED_IN_A_LIST);
    const shownOfSteps = fullPlanOf(MAX_STEPS).map(
      ({ title, instructions }) =>
        `${title}\n${instructions.slice(0, 1_000)}\n[The rest of what this step asked, 19000 more characters,`,
    );
    const shownOutside = `did not expect:\n- ${pathsOutside[0]}\n- ${pathsOutside[1]}\n[Not named here: 19 more.]\n\n`;
    const parts = [
      INTENT,
      ...shownOfSteps,
      ...notesShown,
      ...notesWithNoRoom,
      `\n\n${NOTES_NOT_LISTED}\n\n`,
      ...assumptions,
      `git diff ${project.trunk}...HEAD`,
      ...gates.map((gate) => gate.name),
      `The check ${flakyGate} refused this change once`,
      REFUSAL.detail,
      ...[...checksNamed, ...testsNamed].map((path) => `- ${path}\n`),
      `${checksNamed.at(-1)}\nThis list is full,`,
      `${testsNamed.at(-1)}\nThis list is full,`,
      `git diff --numstat --no-renames ${project.trunk}...HEAD`,
      GUIDANCE,
      ...reviewNotes.map((note) => `- ${note}\n`),
      `${COMMENT_RULE.slice(0, 1_494)} [cut]\n\n`,
      ...findings.flatMap(({ path, problem, evidence }) => [
        `${path}:12 (against step ${MAX_STEPS} of the plan, which a rule of the repository forbids): ${problem}`,
        evidence,
      ]),
      `It was refused because: ${NO_VERDICT}`,
    ];
    expect(INTENT).toHaveLength(MAX_INTENT_CHARS);
    expect(new Set([...checksNamed, ...testsNamed]).size).toBe(2 * MOST_JUDGES_NAMED_IN_A_LIST);
    expect(opening.split(shownOutside)).toHaveLength(MAX_STEPS + 1);
    expect(parts.filter((part) => !opening.includes(part))).toEqual([]);
    expect(BriefSchema.safeParse(request?.brief).error).toBeUndefined();
    expect(RunRequestSchema.safeParse(request).data).toEqual(request);
  });

  it("parses as a run request also when the paths outside are short and many", async () => {
    const request = await lastReviewRequestAtEveryLimit(pathsOutsideOf(50));

    const opening = request?.brief.opening ?? "";
    expect(opening).toContain(`did not expect:\n- ${pathsOutsideOf(50)[0]}\n`);
    expect([...notesShown, ...notesWithNoRoom].filter((note) => !opening.includes(note))).toEqual([]);
    expect(BriefSchema.safeParse(request?.brief).error).toBeUndefined();
    expect(RunRequestSchema.safeParse(request).data).toEqual(request);
  });

  it("parses as a run request with what differs from the approved change as long as it may be, after a clash or none", async () => {
    await expectLongestDifferenceToParse(clashThenGiveNoVerdict, "that clash was settled since.");
    await expectLongestDifferenceToParse(comeBackThenGiveNoVerdict, "it has come back since to be reviewed.");
  });
});
