import { InstantSchema, MS_PER_DAY, NO_USAGE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { type FakeEnding, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { measured } from "../../testing/measuring.ts";
import { open } from "../../testing/requests.ts";
import { historyOfBodies, opened, rescued } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const DAY_30 = 30 * MS_PER_DAY;

/** Every rung of the ladder: one attempt, a diagnosis, the rescue, two contenders and one new plan. */
const CLIMBING = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "fake", model: "diagnoser" },
    rescue: { runtime: "fake", model: "strongest" },
    compete: [
      { runtime: "fake", model: "first" },
      { runtime: "fake", model: "second" },
    ],
  },
  replan: { times: 1 },
});

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };

/** Why the step of the contended stream keeps failing: longer than a fact repeats of what was said. */
const CAUSE = `The test pins the price in dollars, ${"while the step asks for cents, ".repeat(6)}so every run that does what was asked is refused.`;

/** What the planner of every stream took for granted. */
const taken = (stream: string) => [`${stream} takes the prices in cents.`];

/**
 * A day of work: a stream that the second contender finished after a diagnosis and the rescue, one
 * that nothing finished until it was planned again, one that climbed every rung and got no new plan,
 * and one that its first run finished.
 */
async function aClimb() {
  const clock = handClock(DAY_30 + 5_000);
  const app = testApplication({ policy: CLIMBING, clock });
  const { world } = app;
  world.onPlan = ({ workspace }) => ({
    steps: [{ title: "Do the work", instructions: "Do it." }],
    assumptions: taken(workspace.stream),
  });
  world.onRun = ({ workspace, route, instructions }) => {
    clock.advance(60_000);
    if (workspace.stream === "smooth") return done;
    if (workspace.stream === "hopeless") return gaveUp;
    if (workspace.stream === "contended") return route.model === "second" ? done : gaveUp;
    return instructions === "Do what was asked." ? done : gaveUp;
  };
  world.onReplan = ({ workspace }) =>
    workspace.stream === "hopeless"
      ? { kind: "failed", why: "The planner crashed." }
      : { steps: [{ title: "Do the work", instructions: "Do what was asked." }], assumptions: [] };
  world.onDiagnose = ({ workspace }) => ({
    cause: workspace.stream === "replanned" ? "The model keeps the prices in dollars." : CAUSE,
    evidence: "src/model.ts:12 divides by 100.",
    advice: "Keep the cents.",
  });
  for (const stream of ["contended", "replanned", "hopeless", "smooth"]) await open(app, id(stream));
  await runUntilIdle(app);
  return measured(app);
}

const ofLadder = (facts: readonly string[]) => facts.filter((fact) => fact.startsWith("ladder: "));

describe("what boros measured of the ladder", () => {
  it("tells of each stream that climbed it how far it went, rung by rung, and how it ended", async () => {
    const { facts } = await aClimb();

    expect(ofLadder(facts)).toEqual([
      `ladder: contended » was diagnosed: ${CAUSE.slice(0, 154)} [cut], then handed to the rescue, then handed to contender 2, and is merged`,
      `ladder: hopeless » was diagnosed: ${CAUSE.slice(0, 131)} [cut], then handed to the rescue, then handed to contender 2, then planned again, with no plan back, and is parked, attempts_exhausted`,
      "ladder: replanned » was diagnosed: The model keeps the prices in dollars, then handed to the rescue, then handed to contender 2, then planned again, and is merged",
    ]);
    expect(facts.join("\n")).not.toContain("smooth was");
  });

  it("cuts only the cause of a line that would be longer than a fact may be, so that it still says how the stream ended", async () => {
    const { facts } = await aClimb();
    const hopeless = ofLadder(facts).find((fact) => fact.startsWith("ladder: hopeless "));

    expect(hopeless).toHaveLength(300);
    expect(hopeless?.endsWith(", and is parked, attempts_exhausted")).toBe(true);
  });

  it("is the same text for the same log", async () => {
    expect(await aClimb()).toEqual(await aClimb());
  });

  it("takes what the planner of a stream that climbed took for granted for a lead, and not of one that climbed nothing", async () => {
    const { facts, signals } = await aClimb();

    expect(facts.filter((fact) => fact.startsWith("assumed: "))).toEqual([
      `assumed: contended: ${taken("contended")[0]} » its planner took this for granted`,
      `assumed: hopeless: ${taken("hopeless")[0]} » its planner took this for granted`,
      `assumed: replanned: ${taken("replanned")[0]} » its planner took this for granted`,
    ]);
    // Three streams climbed, and the numbers and what was taken for granted are not signals.
    expect(signals).toBe(facts.filter((fact) => !/^(numbers|assumed): /.test(fact)).length);
    expect(signals).toBeGreaterThanOrEqual(3);
  });
});

const NOW = InstantSchema.parse(DAY_30 + 5_000);
const SINCE = 23 * MS_PER_DAY;
const feedback = { kind: "run_failed", why: "It gave up." };
const asked = { type: "DiagnosisStarted", step: 0, feedback, route: { runtime: "fake" } };
const diagnosed = (cause: string) => ({
  type: "StepDiagnosed",
  step: 0,
  cause,
  evidence: "e",
  advice: "a",
  usage: NO_USAGE,
});
const granted = (contender?: number) => ({
  type: "StepRetryGranted",
  step: 0,
  attempt: 2,
  feedback,
  ...(contender === undefined ? {} : { contender, clean: true }),
});
const replanning = { type: "ReplanningStarted", step: 0, feedback, route: { runtime: "fake" } };
const notReplanned = { type: "ReplanningFailed", why: "The planner crashed.", usage: NO_USAGE };
/**
 * The rungs that the lines of the ladder name, for logs made by hand, one stream each. Such a log
 * holds the rungs and little else, so how its stream ended is left out: a log of real work holds it above.
 */
const ladderOf = (...histories: (readonly (readonly [number, unknown])[])[]) =>
  ofLadder(
    evidenceOf(
      TEST_PROJECT.id,
      histories.map((bodies, index) => historyOfBodies(`s${index}`, bodies)),
      NOW,
    ).facts,
  ).map((line) => line.replace(/, and is inconsistent$/, ""));

describe("a line of the ladder", () => {
  it("says the cause of the last diagnosis made, and that a diagnosis gave no answer when none did", () => {
    expect(
      ladderOf(
        [
          [SINCE, opened],
          [SINCE, asked],
          [SINCE, diagnosed("The first cause.")],
          [SINCE, asked],
          [SINCE, diagnosed("The last cause.")],
          [SINCE, { type: "DiagnosisFailed", step: 0, why: "It crashed.", usage: NO_USAGE }],
        ],
        [
          [SINCE, opened],
          [SINCE, asked],
          [SINCE, { type: "DiagnosisFailed", step: 0, why: "It crashed.", usage: NO_USAGE }],
          [SINCE, replanning],
          [SINCE, notReplanned],
        ],
      ),
    ).toEqual([
      "ladder: s0 » was diagnosed: The last cause",
      "ladder: s1 » was diagnosed, with no answer, then planned again, with no plan back",
    ]);
  });

  it("names the last contender that a step was handed to, also when it then had a try of its own", () => {
    expect(
      ladderOf([
        [SINCE, granted(0)],
        [SINCE, granted(1)],
        [SINCE, granted()],
      ]),
    ).toEqual(["ladder: s0 » was handed to contender 2"]);
  });

  it("reads a rung from the first instant of the window, and none from the instant before", () => {
    expect(ladderOf([[SINCE, rescued]])).toEqual(["ladder: s0 » was handed to the rescue"]);
    expect(ladderOf([[SINCE - 1, rescued]])).toEqual([]);
    expect(ladderOf([[SINCE, granted()]])).toEqual([]);
  });

  it("tells nothing of a new plan that an analyst asked for, and tells the one of the ladder in the same stream", () => {
    const byAnalyst = { ...replanning, feedback: { kind: "asked_by_analyst", why: "It is one change." } };
    const cameBack = {
      type: "StreamReplanned",
      step: 0,
      steps: [{ title: "Add both", instructions: "Create both." }],
      assumptions: [],
      usage: NO_USAGE,
    };
    const ofAnalyst = [byAnalyst, cameBack].map((body) => [SINCE, body] as const);
    const ofLadderWithNoPlan = [replanning, notReplanned].map((body) => [SINCE, body] as const);
    expect(ladderOf([[SINCE, opened], ...ofAnalyst])).toEqual([]);
    expect(
      ladderOf([
        [SINCE - 1, byAnalyst],
        [SINCE, cameBack],
      ]),
    ).toEqual([]);
    expect(ladderOf([...ofAnalyst, ...ofLadderWithNoPlan])).toEqual([
      "ladder: s0 » was planned again, with no plan back",
    ]);
    expect(ladderOf([...ofAnalyst, [SINCE, replanning], [SINCE, cameBack]])).toEqual([
      "ladder: s0 » was planned again",
    ]);
  });
});
