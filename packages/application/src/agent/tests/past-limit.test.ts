import { type GateOutcome, MAX_SUMMARY_CHARS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { type FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  EVERY_RUNG,
  FINISHED,
  IN_COMMANDS,
  IN_THE_MODEL,
  LINE_OF_EACH_RUN,
  NOT_MEASURED,
  NOTES,
  PAST_LIMIT,
  type RunOfWorld,
  SMALLER_STEPS,
  worldWhoseRunsTake,
} from "../../testing/past-limit.ts";
import { historyOf, oneStep, open, plan, statusOf, stream } from "../../testing/requests.ts";
import type { RunRequest } from "../run-contract.ts";

const AS_FIRST_ASKED = "Create the book model.";
const REFUSED: GateOutcome = { kind: "failed", gate: "tests", detail: "expected 2, got 3" };
const GAVE_UP: RunOfWorld = { ending: { kind: "failed", why: "it does not build" } };

const WENT_TO_COMMANDS =
  "passed its time limit and was stopped, and most of its time went to commands and waiting, not to the work.\nLook at what is in this folder and go on from there.\nDo not run those commands again, because the checks of the step are run for it after your run ends. Run only what tells you whether what you still change is right.\n\n";

async function carriedOut(world: FakeWorld, policy = EVERY_RUNG): Promise<TestApplication> {
  const app = testApplication({ policy, world });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

const eventsOf = async (app: TestApplication) => (await historyOf(app, stream)).map(({ body }) => body);

const askedFor = ({ world }: TestApplication) =>
  world.requests.map(({ purpose, instructions, attempt }) => [purpose, instructions, attempt]);

const NEW_PLAN_AND_ITS_STEPS = [
  ["replan", "Sell books", 1],
  ["implement", "Only the fields.", 1],
  ["implement", "Only the prices.", 1],
];

describe("a run past its time limit with most of its time in commands", () => {
  it("is followed by a run of the same attempt, in the same folder and session, that spends no attempt", async () => {
    const app = await carriedOut(worldWhoseRunsTake(IN_COMMANDS));

    expect(askedFor(app)).toEqual([
      ["implement", AS_FIRST_ASKED, 1],
      ["implement", AS_FIRST_ASKED, 1],
    ]);
    const [first, second] = app.world.requests;
    expect(second?.workspace).toEqual(first?.workspace);
    expect(second?.session).toBe(`session-of-${first?.run.id}`);
    expect(app.world.opened.slice(0, 2)).toEqual([`prepare ${stream}`, `reopen ${stream}`]);
    expect(app.world.memory.trunkFile(NOTES)).toBe(LINE_OF_EACH_RUN.repeat(2));
    expect((await eventsOf(app)).slice(1, 5)).toMatchObject([
      { type: "RunStarted", step: 0, attempt: 1 },
      { type: "RunPastLimit", step: 0, attempt: 1, why: PAST_LIMIT.why, timeWentTo: "commands" },
      { type: "StepRetryGranted", step: 0, attempt: 1, feedback: { kind: "past_limit" } },
      { type: "RunStarted", step: 0, attempt: 1 },
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has the next run told where the time went, to go on and not to run those commands again", async () => {
    const app = await carriedOut(worldWhoseRunsTake(IN_COMMANDS));

    const brief = app.world.requests[1]?.brief;
    expect(brief?.followUp?.startsWith(`Your last run ${WENT_TO_COMMANDS}End with your report`)).toBe(true);
    expect(brief?.opening).toContain(
      `\n\nAn earlier run of this step ${WENT_TO_COMMANDS}End with your report`,
    );
    for (const told of [brief?.opening, brief?.followUp]) {
      expect(told).not.toMatch(/stopped and said|cut short|refused/);
    }
  });

  it("has the next run told the findings that the change still owes, when it was answering a review", async () => {
    const world = worldWhoseRunsTake(FINISHED, IN_COMMANDS);
    const findings = [{ path: "src/model.ts", problem: "It rounds too early.", evidence: "f(1.5) gives 1." }];
    let reviews = 0;
    world.onReview = () =>
      ++reviews === 1 ? { verdict: "reject", findings } : { verdict: "approve", findings: [] };
    const app = await carriedOut(world, PolicySchema.parse({ ...EVERY_RUNG, review: { fromTier: "T0" } }));

    const next = world.requests.filter(({ purpose }) => purpose === "implement")[2];
    for (const told of [next?.brief.opening, next?.brief.followUp]) {
      expect(told).toContain(
        `${WENT_TO_COMMANDS}The earlier run was answering a review of the work in this folder, which found these problems:\n1. src/model.ts: It rounds too early.\n   What shows it: f(1.5) gives 1.\n`,
      );
    }
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is in the list of what was tried that whoever diagnoses the step reads later", async () => {
    const app = await carriedOut(worldWhoseRunsTake(IN_COMMANDS, GAVE_UP, GAVE_UP, GAVE_UP));

    const asked = app.world.requests.find(({ purpose }) => purpose === "diagnose");
    expect(asked?.brief.opening).toContain(
      [
        "What was tried:",
        "- Attempt 1, by fake: it passed its time limit and was stopped, and most of its time went to commands and waiting, not to the work",
        "- Attempt 1, by fake: it stopped and said: it does not build",
      ].join("\n"),
    );
  });

  it("has its reason cut with a mark when it is longer than an event may hold", async () => {
    const why = "x".repeat(MAX_SUMMARY_CHARS + 1);
    const app = await carriedOut(worldWhoseRunsTake({ ...IN_COMMANDS, ending: { ...PAST_LIMIT, why } }));
    expect((await eventsOf(app))[2]).toMatchObject({
      type: "RunPastLimit",
      why: `${"x".repeat(MAX_SUMMARY_CHARS - " [cut]".length)} [cut]`,
    });
  });
});

describe("a run past its time limit whose step is not asked whole again", () => {
  const replanOf = ({ world }: TestApplication): RunRequest | undefined =>
    world.requests.find(({ purpose }) => purpose === "replan");

  it.each([
    ["went to the model", IN_THE_MODEL, "One of its steps was too large for one run: "],
    ["was not measured", NOT_MEASURED, "and where its time went is not known, so that step"],
  ])(
    "is followed by a new plan of smaller steps and by those steps, when its time %s",
    async (_, run, reason) => {
      const app = await carriedOut(worldWhoseRunsTake(run));

      expect(askedFor(app)).toEqual([["implement", AS_FIRST_ASKED, 1], ...NEW_PLAN_AND_ITS_STEPS]);
      const asked = replanOf(app);
      expect(asked?.brief.opening).toContain(reason);
      expect(asked?.brief.opening).toContain(
        "ask for smaller steps in its place, each small enough to end well inside one run.",
      );
      expect(asked?.workspace).toEqual(app.world.requests[0]?.workspace);
      expect((await eventsOf(app)).find(({ type }) => type === "StreamReplanned")).toMatchObject({
        steps: SMALLER_STEPS,
      });
      expect((await statusOf(app, stream)).status).toBe("merged");
    },
  );

  it("is followed by a new plan and not by a third run, when an earlier run of the step passed the limit too", async () => {
    const app = await carriedOut(worldWhoseRunsTake(IN_COMMANDS, IN_COMMANDS));

    expect(askedFor(app)).toEqual([
      ["implement", AS_FIRST_ASKED, 1],
      ["implement", AS_FIRST_ASKED, 1],
      ...NEW_PLAN_AND_ITS_STEPS,
    ]);
    expect(replanOf(app)?.brief.opening).toContain(" A second run of one of its steps passed the time limit");
  });

  it("is followed by a new plan also when a gate refused the work between the two, and the planner reads of both", async () => {
    const world = worldWhoseRunsTake(IN_COMMANDS, FINISHED, IN_COMMANDS);
    let rounds = 0;
    world.onGates = () => (++rounds === 1 ? REFUSED : { kind: "passed" });
    const app = await carriedOut(world);

    expect(askedFor(app)).toEqual([
      ["implement", AS_FIRST_ASKED, 1],
      ["implement", AS_FIRST_ASKED, 1],
      ["implement", AS_FIRST_ASKED, 2],
      ...NEW_PLAN_AND_ITS_STEPS,
    ]);
    const told = replanOf(app)?.brief.opening;
    expect(told).toContain(
      "the oldest first:\n- Attempt 1, by fake: most of its time went to commands and waiting, not to the work\n\n",
    );
    expect(told).toContain(
      "The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
    );
  });
});

describe("a session past its time limit that is no run of a step", () => {
  it("is a planning that failed", async () => {
    const app = testApplication({ policy: EVERY_RUNG });
    app.world.onPlan = () => PAST_LIMIT;
    await open(app, stream);
    await runUntilIdle(app);
    expect(await eventsOf(app)).toContainEqual(
      expect.objectContaining({ type: "PlanningFailed", why: PAST_LIMIT.why }),
    );
  });

  it("is a review that failed", async () => {
    const world = worldWhoseRunsTake();
    world.onReview = () => PAST_LIMIT;
    const app = await carriedOut(world, PolicySchema.parse({ ...EVERY_RUNG, review: { fromTier: "T0" } }));
    expect(await eventsOf(app)).toContainEqual(
      expect.objectContaining({ type: "ReviewFailed", why: PAST_LIMIT.why }),
    );
  });

  it("is a diagnosis that failed", async () => {
    const world = worldWhoseRunsTake(GAVE_UP, GAVE_UP, GAVE_UP);
    world.onDiagnose = () => PAST_LIMIT;
    const app = await carriedOut(world);
    expect(await eventsOf(app)).toContainEqual(
      expect.objectContaining({ type: "DiagnosisFailed", why: PAST_LIMIT.why }),
    );
  });

  it("is a new plan that did not come", async () => {
    const world = worldWhoseRunsTake(IN_THE_MODEL);
    world.onReplan = () => PAST_LIMIT;
    const app = await carriedOut(world);
    expect(await eventsOf(app)).toContainEqual(
      expect.objectContaining({ type: "ReplanningFailed", why: PAST_LIMIT.why }),
    );
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
  });
});
