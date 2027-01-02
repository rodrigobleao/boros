import { type GateOutcome, MAX_REMOTE_REFUSAL_DETAIL_CHARS, PlanSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import {
  ChecksWithTrunkReadApart,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../../testing/checked-projects.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { FINDING } from "../../testing/record-logs.ts";
import { historyOf, plan, statusOf, stream } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { readWholeChangeRefusedOnceSealed } from "../refused-whole.ts";

const threeSteps = PlanSchema.parse([
  { title: "Add the model", instructions: "A book." },
  { title: "Add the endpoint", instructions: "List the books." },
  { title: "Add the page", instructions: "Show the books." },
]);
const policy = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 3,
  replan: { times: 1 },
  review: { fromTier: "T0" },
});
const PASSED: GateOutcome = { kind: "passed" };

const refusing = (detail: string): GateOutcome => ({ kind: "failed", gate: "mutation", detail });
const doubting = (detail: string) => ({ ...refusing(detail), certain: false });

const STEPS_AND_HOW_TO_SEE_THEM = [
  "The steps of the whole change, each one done and committed:",
  "1. Add the model",
  "2. Add the endpoint",
  "3. Add the page",
  "See the work of all of them with: git diff main...HEAD",
];
const THESE_STEPS =
  "The refusal names lines of the change. These steps wrote them, or changed the files they are in:";
const NO_STEP =
  "As far as boros can tell, the refusal names no line of the change that one of these steps wrote.";
const MEND_ANY = "You may mend the work of any step, and not only of the last one.";

const refusedWhole = (detail: string, behind: readonly string[]) =>
  [
    `Every step of this request was done and committed. Then the checks at the project's remote judged the whole change, and the check mutation refused it. The end of what the check printed:\n${detail}`,
    ...STEPS_AND_HOW_TO_SEE_THEM,
    ...behind,
    MEND_ANY,
    "The work of every step is in this folder. Start from it and make the checks pass, whichever step the refused lines are of.\n\nEnd with your report",
  ].join("\n");

const refusedOnTop = (detail: string, behind: readonly string[]) =>
  [
    `The work of this request was done, checked and read. Then the trunk took other work and moved under it, and the work was put on top of the trunk as it is now, with no clash of lines. There the check mutation refused it. The end of what the check printed:\n${detail}`,
    ...STEPS_AND_HOW_TO_SEE_THEM,
    ...behind,
    MEND_ANY,
    "It is in this folder, on top of the trunk. Make the work pass the checks on top of the trunk as it is now, and keep what the trunk did.\n\nEnd with your report",
  ].join("\n");

function worldWhereEachStepWritesFiles(): FakeWorld {
  const world = new FakeWorld();
  const { memory } = world;
  memory.repository.land("README.md", "A shop.\n");
  world.onRun = ({ step, attempt, workspace: { path } }) => {
    memory.write(path, `src/step-${step + 1}.ts`, `written by step ${step + 1}\nin its attempt ${attempt}\n`);
    if (step === 1) memory.write(path, "README.md", "A shop.\nIt lists books.\n");
    return DONE;
  };
  return world;
}

type Story = {
  readonly answers: readonly GateOutcome[];
  readonly project?: typeof PROJECT_CHECKED_ONCE_WHOLE;
  readonly world?: FakeWorld;
  readonly troubles?: RecordedTroubles;
};

async function deliver({ answers, ...parts }: Story) {
  const checks = new ChecksWithTrunkReadApart();
  const usual = { project: PROJECT_CHECKED_ONCE_WHOLE, world: worldWhereEachStepWritesFiles() };
  const app = testApplication({ policy, checks, ...usual, ...parts });
  const trunks: string[] = [];
  checks.onChecks = () => answers[trunks.push(app.world.trunk) - 1] ?? PASSED;
  await plan(app, stream, threeSteps);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  return { app, checks, trunks };
}

const eventsOf = async (app: TestApplication) => (await historyOf(app, stream)).map(({ body }) => body);

const refusalsIn = async (app: TestApplication) =>
  (await eventsOf(app)).filter((body) => body.type === "GatesFailed");

const wholeChangeRefusedIn = async (app: TestApplication) =>
  readWholeChangeRefusedOnceSealed(PROJECT_CHECKED_ONCE_WHOLE, await historyOf(app, stream));

const lastRunOf = ({ world }: TestApplication) =>
  world.requests.filter(({ purpose }) => purpose === "implement").at(-1);

function landsBeforeEntering(world: FakeWorld, path: string, content: string): FakeWorld {
  const { repository } = world.memory;
  let hasLanded = false;
  world.onReview = () => {
    if (!hasLanded) repository.land(path, content);
    hasLanded = true;
    return { verdict: "approve", findings: [] };
  };
  return world;
}

describe("a whole change of three steps that the checks at the remote refuse", () => {
  const detail = "src/step-1.ts:2: 1 wrong change survived";

  it("goes back to a run that is told all the steps and that the first one wrote the refused line, and enters once the remote passed it", async () => {
    const { app, checks, trunks } = await deliver({ answers: [refusing(detail)] });

    const failure = { gate: "mutation", detail, writtenBySteps: [0] };
    const events = await eventsOf(app);
    expect(await refusalsIn(app)).toStrictEqual([
      { type: "GatesFailed", purpose: "change", ...failure, trunkUnder: trunks[0] },
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "StepRetryGranted",
        step: 2,
        attempt: 2,
        feedback: { kind: "change_refused", ...failure },
      }),
    );
    const told = refusedWhole(detail, [THESE_STEPS, "1. Add the model"]);
    expect(lastRunOf(app)?.brief.opening).toContain(`\n\n${told}`);
    expect(lastRunOf(app)?.brief.followUp?.startsWith(told)).toBe(true);
    expect(checks.judged).toHaveLength(2);
    expect(app.world.trunk).toBe(checks.judged[1]);
  });

  it("goes back in the same way when it is refused on top of a trunk that took other work", async () => {
    const world = landsBeforeEntering(worldWhereEachStepWritesFiles(), "notes.txt", "from elsewhere\n");
    const { app, checks, trunks } = await deliver({ answers: [PASSED, refusing(detail)], world });

    const failure = { gate: "mutation", detail, writtenBySteps: [0] };
    expect(await refusalsIn(app)).toStrictEqual([
      { type: "GatesFailed", purpose: "integration", ...failure, trunkUnder: trunks[1] },
    ]);
    const told = refusedOnTop(detail, [THESE_STEPS, "1. Add the model"]);
    expect(lastRunOf(app)?.brief.opening).toContain(`\n\n${told}`);
    expect(lastRunOf(app)?.brief.followUp?.startsWith(told)).toBe(true);
    expect(checks.judged).toHaveLength(3);
    expect(world.memory.repository.filesOf(world.trunk).get("notes.txt")).toBe("from elsewhere\n");
  });

  it("goes back in the same way when the remote was not certain, was asked again and refused it again", async () => {
    const { app, checks } = await deliver({ answers: [doubting(detail), refusing(detail)] });

    expect(checks.judged).toHaveLength(3);
    expect(await refusalsIn(app)).toMatchObject([{ purpose: "change", writtenBySteps: [0] }]);
    const told = refusedWhole(detail, [THESE_STEPS, "1. Add the model"]);
    expect(lastRunOf(app)?.brief.opening).toContain(`\n\n${told}`);
  });

  it.each([
    ["of two steps", "src/step-3.ts:1 src/step-1.ts:2:7 src/step-1.ts:1", [0, 2]],
    ["that a step wrote in a file of the trunk", "README.md:2: too long", [1]],
    ["of the trunk, by the steps that changed its file", "README.md:1: too long", [1]],
    ["that the file does not have, by the steps that changed it", "src/step-2.ts:90", [1]],
    ["of the change and of a path outside it", "../src/step-1.ts:1 src/step-2.ts:1 lib/other.ts:4", [1]],
  ])("names the steps behind lines %s", async (_which, printed, writtenBySteps) => {
    const { app } = await deliver({ answers: [refusing(printed)] });
    expect(await refusalsIn(app)).toMatchObject([{ detail: printed, writtenBySteps }]);
    const titles = writtenBySteps.map((step) => `${step + 1}. ${threeSteps[step]?.title}`);
    expect(lastRunOf(app)?.brief.opening).toContain(refusedWhole(printed, [THESE_STEPS, ...titles]));
  });

  it.each([
    ["names no line", "3 wrong changes went unnoticed"],
    ["names a path outside the change", "lib/other.ts:4 /src/step-1.ts:1 ../../src/step-1.ts:1 --output=x:1"],
  ])("says that it knows of no step when the refusal %s", async (_which, printed) => {
    const { app, trunks } = await deliver({ answers: [refusing(printed)] });
    expect(await refusalsIn(app)).toStrictEqual([
      { type: "GatesFailed", purpose: "change", gate: "mutation", detail: printed, trunkUnder: trunks[0] },
    ]);
    expect(lastRunOf(app)?.brief.opening).toContain(refusedWhole(printed, [NO_STEP]));
  });

  it("names the step of a line that the report has no room for", async () => {
    const printed = `mutation refused\n${detail}\n${"3 wrong changes went unnoticed\n".repeat(200)}`;
    const { app } = await deliver({ answers: [refusing(printed)] });

    const [refusal] = await refusalsIn(app);
    expect(refusal).toMatchObject({ writtenBySteps: [0] });
    expect(refusal?.detail).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(refusal?.detail).not.toContain("src/step-1.ts");
  });

  it("is refused all the same when the steps cannot be looked up, and says so to whoever runs boros", async () => {
    const world = worldWhereEachStepWritesFiles();
    vi.spyOn(world, "stepsThatWroteLines").mockRejectedValueOnce(new Error("The disk is away."));
    const troubles = new RecordedTroubles();
    const answers = [refusing(detail), refusing(detail)];
    const { app, trunks } = await deliver({ answers, world, troubles });

    const about = `the steps behind a refusal of the stream ${stream}`;
    const failure = { type: "GatesFailed", purpose: "change", gate: "mutation", detail };
    expect(await refusalsIn(app)).toStrictEqual([
      { ...failure, trunkUnder: trunks[0] },
      { ...failure, writtenBySteps: [0], trunkUnder: trunks[1] },
    ]);
    expect(troubles.told.filter((trouble) => trouble.about === about)).toEqual([
      {
        about,
        wrong: [`${about} could not be looked up, and the refusal is told without them: The disk is away.`],
      },
      { about, wrong: [] },
    ]);
  });

  it("is told the steps of the plan in force when a review had a part of it planned again", async () => {
    const world = worldWhereEachStepWritesFiles();
    world.onReview = () =>
      world.requests.every(({ purpose }) => purpose !== "replan")
        ? { verdict: "reject", findings: [{ ...FINDING, stepAgainstRule: 2 }] }
        : { verdict: "approve", findings: [] };
    world.onReplan = () => ({
      steps: [
        { title: "Page the endpoint", instructions: "Ten books a page." },
        { title: "Page the page", instructions: "Show ten books." },
      ],
      assumptions: [],
    });
    const { app } = await deliver({ answers: [PASSED, refusing("src/stream-1.ts:2")], world });

    expect((await eventsOf(app)).map(({ type }) => type)).toContain("StreamReplanned");
    expect(await refusalsIn(app)).toMatchObject([{ purpose: "change", writtenBySteps: [2] }]);
    expect(lastRunOf(app)?.brief.opening).toContain(
      [
        "each one done and committed:\n1. Add the model\n2. Page the endpoint\n3. Page the page",
        "See the work of all of them with: git diff main...HEAD",
        THESE_STEPS,
        "3. Page the page",
        MEND_ANY,
      ].join("\n"),
    );
  });
});

describe("a refusal that is not of the remote about a whole change", () => {
  const detail = "src/step-1.ts:1: 1 wrong change survived";

  it("names no step when the remote refuses one step, whose run is told of that step alone", async () => {
    const world = worldWhereEachStepWritesFiles();
    const lookUp = vi.spyOn(world, "stepsThatWroteLines");
    const { app, trunks } = await deliver({
      answers: [PASSED, refusing(detail)],
      project: PROJECT_CHECKED_AFTER_EVERY_STEP,
      world,
    });
    expect(lookUp).not.toHaveBeenCalled();
    expect(await refusalsIn(app)).toStrictEqual([
      { type: "GatesFailed", purpose: "step", gate: "mutation", detail, trunkUnder: trunks[1] },
    ]);
    const answer = app.world.requests.find(({ step, attempt }) => step === 1 && attempt === 2);
    expect(answer?.brief.opening).toContain("the check mutation refused it");
    expect(answer?.brief.opening).not.toContain("The steps of the whole change");
    expect(await wholeChangeRefusedIn(app)).toBeUndefined();
  });

  it.each([
    ["at once", [PASSED]],
    ["after the remote doubted it there", [PASSED, doubting(detail)]],
  ] satisfies [string, GateOutcome[]][])(
    "names no step when a gate of this machine refuses the work on top of the trunk %s",
    async (_when, answers) => {
      const world = landsBeforeEntering(worldWhereEachStepWritesFiles(), "notes.txt", "from elsewhere\n");
      const answered = world.onGates;
      let hasRefused = false;
      world.onGates = (request) => {
        const isDue = world.log.includes(`review ${stream} round 1`);
        const isAnswered = world.candidates.offered.length === answers.length;
        if (hasRefused || !isDue || !isAnswered) return answered(request);
        hasRefused = true;
        return { kind: "failed", gate: "tests", detail, certain: true };
      };
      const { app } = await deliver({ answers, world });

      expect(await refusalsIn(app)).toStrictEqual([
        { type: "GatesFailed", purpose: "integration", gate: "tests", detail, times: expect.any(Array) },
      ]);
      const brief = lastRunOf(app)?.brief;
      expect(brief?.opening).toContain("There the check tests refused it.");
      expect(brief?.opening).not.toContain("The steps of the whole change");
      expect(brief?.followUp?.startsWith("Your work of this request was done")).toBe(true);
      expect(await wholeChangeRefusedIn(app)).toBeUndefined();
    },
  );
});
