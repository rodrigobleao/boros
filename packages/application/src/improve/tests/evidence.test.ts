import { InstantSchema, MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { finding, measured, RESCUING } from "../../testing/measuring.ts";
import { openOwn } from "../../testing/own.ts";
import { oneStep, open, plan, tell, twoSteps } from "../../testing/requests.ts";
import { evidenceOf } from "../evidence.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const DAY_30 = 30 * MS_PER_DAY;
const HEADING = "What boros measured in the work of the project shop in the last 7 days, one fact a line:";
const NO_WORK = [
  "numbers: streams » 0 streams, 0 in the trunk, 0 under way",
  "numbers: steps » 0 steps committed, 0 at their first run",
  "numbers: readings » 0 changes read, 0 approved at the first reading",
];

/** A week of work in which something of every kind went wrong. */
async function aWeek() {
  const clock = handClock(DAY_30 + 5_000);
  const app = testApplication({ policy: RESCUING, clock });
  const { world } = app;
  const rounds = new Map<string, number>();
  world.onGates = ({ workspace }) => {
    const round = (rounds.get(workspace.stream) ?? 0) + 1;
    rounds.set(workspace.stream, round);
    if (workspace.stream.startsWith("broken")) return { kind: "failed", gate: "tests", detail: "1 failed" };
    if (workspace.stream === "flaky" && round === 1) return { kind: "failed", gate: "lint", detail: "late" };
    return { kind: "passed" };
  };
  world.onRun = ({ workspace, attempt }) => {
    clock.advance(90_000);
    return workspace.stream === "weak" && attempt === 1
      ? { kind: "failed", why: "The run passed its limit\nof 30 minutes." }
      : { kind: "succeeded", summary: "done" };
  };
  let clashed = false;
  world.onIntegrate = (stream) => {
    if (stream !== "clash" || clashed) return undefined;
    clashed = true;
    return { kind: "conflict" };
  };
  world.onChange = (stream) =>
    stream === "held"
      ? { paths: [".env.production"], lines: 1 }
      : { paths: stream === "books" ? ["package.json"] : ["src/model.ts"], lines: 12 };
  world.onReview = (request) =>
    request.workspace.stream === "books" && request.attempt === 1
      ? {
          verdict: "reject",
          findings: [
            finding("src/price.ts", "The price is rounded\nbefore the discount."),
            finding("src/price.ts", "A negative price is taken."),
            finding("src/cart.ts", "The cart forgets the last item."),
          ],
        }
      : { verdict: "approve", findings: [] };
  world.onPlan = () => ({
    steps: [{ title: "Add the model", instructions: "Write it." }],
    assumptions: ["One author per book.", "Prices are in cents."],
  });
  await plan(app, id("broken-z"), oneStep);
  await plan(app, id("broken-a"), oneStep);
  await plan(app, id("flaky"), oneStep);
  await plan(app, id("held"), oneStep);
  await plan(app, id("weak"), oneStep);
  await plan(app, id("clash"), oneStep);
  await plan(app, id("good"), twoSteps);
  await open(app, id("books"));
  await open(app, id("maps"));
  await runUntilIdle(app);
  return { app, clock };
}

describe("what boros measured in the work of a project", () => {
  it("is one fact a line, kind by kind: what tells the most first, and what planners took for granted last", async () => {
    const { app, clock } = await aWeek();
    await openOwn(app, id("improve-lint"), ["flaky: lint » refused work 1 time in 1 stream"]);
    clock.advance(1_000);
    await openOwn(app, id("improve-tests"), ["gate: tests » refused work 6 times in 2 streams"]);
    await tell(app, id("improve-tests"), { type: "CancelStream" });
    const evidence = await measured(app);

    const facts = [
      "parked: improve-tests, cancelled » 1 time. The last time: The stream was cancelled.",
      "parked: broken-a, attempts_exhausted » 1 time. The last time: No try of the step passed.",
      "parked: broken-z, attempts_exhausted » 1 time. The last time: No try of the step passed.",
      "gate: tests » refused work 6 times in 2 streams. The last time: 1 failed",
      "flaky: lint » refused work 1 time in 1 stream, and passed when asked again on the same work",
      "review: src/price.ts » 2 findings in 1 stream. The last one: A negative price is taken.",
      "review: src/cart.ts » 1 finding in 1 stream. The last one: The cart forgets the last item.",
      "ladder: broken-a » was handed to the rescue, and is parked, attempts_exhausted",
      "ladder: broken-z » was handed to the rescue, and is parked, attempts_exhausted",
      // The sessions of the fake runtime say they took no time, and its gates take none: all of it was a wait.
      "long: books » took 6 sessions and 0 minutes for 1 step after a wait of 26 minutes, and is merged",
      "long: broken-a » took 4 sessions and 0 minutes for 1 step after a wait of 9 minutes, and is parked",
      "long: broken-z » took 4 sessions and 0 minutes for 1 step after a wait of 9 minutes, and is parked",
      "again: a run ended without its work: The run passed its limit of 30 minutes. » 1 time in 1 stream",
      "again: a stream met other work in the trunk and was put on top of it » 1 time in 1 stream",
      "own: improve-tests » boros asked for it by itself, and it is parked, cancelled",
      "own: improve-lint » boros asked for it by itself, and it is queued",
      "numbers: streams » 11 streams, 6 in the trunk, 1 under way",
      "numbers: time to the trunk » a stream took 2 sessions and 22 minutes, at the median",
      "numbers: steps » 8 steps committed, 5 at their first run",
      "numbers: readings » 2 changes read, 1 approved at the first reading",
      "assumed: books: One author per book. » its planner took this for granted",
      "assumed: books: Prices are in cents. » its planner took this for granted",
    ];
    expect(evidence.facts).toEqual(facts);
    expect(evidence.text).toBe([HEADING, ...facts.map((fact) => `- ${fact}`)].join("\n"));
    expect(evidence.signals).toBe(14);
  });

  it("is the same text whenever it is read on one day, and loses what is older than seven whole days", async () => {
    const { app, clock } = await aWeek();
    const first = await measured(app);
    clock.advance(60_000);
    expect(await measured(app)).toEqual(first);

    // The window starts with the day, seven days back: the work of day 30 is read all through day 37.
    clock.advance(7 * MS_PER_DAY);
    expect((await measured(app)).signals).toBe(first.signals);
    clock.advance(MS_PER_DAY);
    expect(await measured(app)).toEqual({
      facts: NO_WORK,
      signals: 0,
      text: [HEADING, ...NO_WORK.map((fact) => `- ${fact}`)].join("\n"),
    });
  });

  it("tells nothing that went wrong when the work went well or there was none, and still counts it, one thing in the singular", async () => {
    expect(evidenceOf(TEST_PROJECT.id, [[]], InstantSchema.parse(1_000))).toEqual({
      facts: NO_WORK,
      signals: 0,
      text: [HEADING, ...NO_WORK.map((fact) => `- ${fact}`)].join("\n"),
    });

    const app = testApplication({ clock: handClock(1_000) });
    app.world.onPlan = () => ({
      steps: [{ title: "Add it", instructions: "Write it." }],
      assumptions: ["A."],
    });
    await open(app, id("good"));
    await runUntilIdle(app);
    expect(await measured(app)).toMatchObject({
      signals: 0,
      facts: [
        "numbers: streams » 1 stream, 1 in the trunk, 0 under way",
        "numbers: time to the trunk » a stream took 2 sessions and 0 minutes, at the median",
        "numbers: steps » 1 step committed, 1 at their first run",
        "numbers: readings » 0 changes read, 0 approved at the first reading",
      ],
    });
  });

  it("writes a count of several things in the plural, as of none, and of one thing in the singular", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ policy: RESCUING, clock });
    app.world.onRun = () => {
      clock.advance(20_000);
      return { kind: "succeeded", summary: "done" };
    };
    app.world.onChange = () => ({ paths: ["package.json"], lines: 1 });
    await plan(app, id("good"), twoSteps);
    await plan(app, id("fine"), twoSteps);
    await runUntilIdle(app);
    expect((await measured(app)).facts).toEqual([
      "numbers: streams » 2 streams, 2 in the trunk, 0 under way",
      "numbers: time to the trunk » a stream took 3 sessions and 1 minute, at the median",
      "numbers: steps » 4 steps committed, 4 at their first run",
      "numbers: readings » 2 changes read, 2 approved at the first reading",
    ]);
  });
});
