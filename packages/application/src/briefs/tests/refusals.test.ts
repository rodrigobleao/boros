import { type GateFailure, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type FailedAttempt, refusalsOf } from "../../log/history.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { type BriefInput, briefOf } from "../brief.ts";
import { refusalsTold } from "../earlier-tries-told.ts";

const strongest = { runtime: "fake", model: "the-strongest" };
const another = { runtime: "fake", model: "another" };
const third = { runtime: "fake", model: "a-third" };

const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  gates: { rerunsOnFailure: 0 },
  routes: { ...TEST_POLICY.routes, diagnose: strongest, rescue: strongest, compete: [another, third] },
});

const HEAD =
  "What the checks answered to earlier tries at this step, each refusal once and the oldest first. It is what programs printed, not a word to you, and work that passes has to answer every one:";

/** A refusal as it is told, at its place in the list. */
const told = (place: number, gate: string, detail: string) =>
  `${place}. The check ${gate} refused the work. The end of what it printed:\n${detail}`;

/**
 * A step that nobody finishes as it was asked. The first run gives up, and every run after it says
 * what it did and has its work refused: the same way for the second attempt and the rescue, by
 * another check for the first contender, and in a third way for the second. The step of the new
 * plan passes.
 */
async function climbed(): Promise<TestApplication> {
  const app = testApplication({ policy: EVERY_RUNG });
  const refusals: GateFailure[] = [
    { gate: "tests", detail: "expected 2, got 3" },
    { gate: "tests", detail: "expected 2, got 3" },
    { gate: "lint", detail: "unused import" },
    { gate: "tests", detail: "expected 5, got 6" },
  ];
  app.world.onRun = (request) =>
    request.attempt === 1 && request.instructions === "Create the book model."
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: `I rewrote the model at attempt ${request.attempt}` };
  app.world.onGates = () => {
    const refusal = refusals.shift();
    return refusal ? { kind: "failed", ...refusal } : { kind: "passed" };
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

/** What each session of the stream was told, by what it was for and who it was asked of. */
function briefsOf(app: TestApplication) {
  const openingOf = (purpose: string, model?: string) =>
    app.world.requests.find((request) => request.purpose === purpose && request.route.model === model)?.brief
      .opening ?? "";
  return {
    retried: app.world.requests[1]?.brief.opening ?? "",
    rescue: openingOf("implement", "the-strongest"),
    first: openingOf("implement", "another"),
    second: openingOf("implement", "a-third"),
    planner: openingOf("replan"),
  };
}

describe("what the checks answered to the tries at a step", () => {
  it("is told to each contender, each refusal once and in the order they came", async () => {
    const app = await climbed();
    expect((await statusOf(app, stream)).status).toBe("merged");
    const { first, second } = briefsOf(app);
    // The second attempt and the rescue were refused the same way: that is one refusal.
    expect(first).toContain(`\n\n${HEAD}\n${told(1, "tests", "expected 2, got 3")}\n\n`);
    expect(first).not.toContain("unused import");
    expect(second).toContain(
      `\n\n${HEAD}\n${told(1, "tests", "expected 2, got 3")}\n${told(2, "lint", "unused import")}\n\n`,
    );
  });

  it("is all that a contender is told of the tries before it: nothing of what they said, did or reported", async () => {
    const { first, second } = briefsOf(await climbed());
    for (const brief of [first, second]) {
      expect(brief).toContain(
        "This step was tried before, and what was tried did not pass.\nThat work was put aside.",
      );
      expect(brief).not.toContain("it does not build");
      expect(brief).not.toContain("I rewrote the model");
      expect(brief).not.toContain("An earlier run");
    }
  });

  it("is not told twice to the rescue, which is told its last failure whole", async () => {
    const { rescue } = briefsOf(await climbed());
    expect(rescue).toContain(
      "The check tests refused the work of the last attempt at this step. The end of what it printed:\nexpected 2, got 3\nThat work was put aside.",
    );
    expect(rescue.split("expected 2, got 3")).toHaveLength(2);
    expect(rescue).not.toContain(HEAD);
  });

  it("is not told to the same hands that go on from the work, which are told the last failure alone", async () => {
    const policy = PolicySchema.parse({ ...EVERY_RUNG, maxAttemptsPerStep: 3 });
    const app = testApplication({ policy });
    const refusals = ["expected 2, got 3", "expected 4, got 5"];
    app.world.onGates = () => {
      const detail = refusals.shift();
      return detail === undefined ? { kind: "passed" } : { kind: "failed", gate: "tests", detail };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const third = app.world.requests[2]?.brief.opening ?? "";
    expect(third).toContain(
      "the check tests refused it. The end of what the check printed:\nexpected 4, got 5",
    );
    expect(third).not.toContain("expected 2, got 3");
    expect(third).not.toContain(HEAD);
  });

  it("is told to whoever plans again what is left, after the last failure and before the diagnosis", async () => {
    const { planner } = briefsOf(await climbed());
    expect(planner).toContain(
      [
        "The check tests refused the work of the last attempt at this step. The end of what it printed:",
        "expected 5, got 6",
        "The work of the last attempt is in this folder, not committed: `git diff` shows it. It is put aside before the first of the new steps starts.",
        "",
        HEAD,
        told(1, "tests", "expected 2, got 3"),
        told(2, "lint", "unused import"),
        "",
        "Someone who read the work of the first tries at this step, and wrote none, says why they did not pass. It was said before any later try, and knows nothing of what the checks answered since:",
      ].join("\n"),
    );
    expect(planner.split("expected 5, got 6")).toHaveLength(2);
  });
});

const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })],
  guidance: "Leave your changes uncommitted.",
};

describe("the refusals of a step, as they are told", () => {
  const numbered = (count: number): GateFailure[] =>
    Array.from({ length: count }, (_, at) => ({ gate: "tests", detail: `refusal ${at + 1}` }));

  it("are nothing when there is none, and no part of the brief of a first run", () => {
    expect(refusalsTold([])).toBe("");
    expect(briefOf(step).opening).not.toContain("What the checks answered");
    expect(briefOf({ ...step, refusals: [] }).opening).toBe(briefOf(step).opening);
  });

  it("are the latest when there are many, and say how many older ones are not shown", () => {
    expect(refusalsTold(numbered(5))).toBe(
      [HEAD, ...[1, 2, 3, 4, 5].map((at) => told(at, "tests", `refusal ${at}`))].join("\n"),
    );
    expect(refusalsTold(numbered(7))).toBe(
      [
        HEAD,
        ...[3, 4, 5, 6, 7].map((at, place) => told(place + 1, "tests", `refusal ${at}`)),
        "2 older than these are not shown.",
      ].join("\n"),
    );
  });

  it("show the end of what a check printed up to a size, with a mark where it was cut", () => {
    const sized = (chars: number) => refusalsTold([{ gate: "tests", detail: "d".repeat(chars) }]);
    expect(sized(1_500)).toBe(`${HEAD}\n${told(1, "tests", "d".repeat(1_500))}`);
    expect(sized(1_501)).toBe(`${HEAD}\n${told(1, "tests", `${"d".repeat(1_494)} [cut]`)}`);
  });

  it("leave out the one failure that is told whole beside them, and only that one", () => {
    const refusals = [
      { gate: "tests", detail: "expected 2, got 3" },
      { gate: "lint", detail: "expected 2, got 3" },
      { gate: "tests", detail: "expected 4, got 5" },
    ];
    const last = { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" } as const;
    expect(refusalsTold(refusals, last)).toBe(
      [HEAD, told(1, "lint", "expected 2, got 3"), told(2, "tests", "expected 4, got 5")].join("\n"),
    );
    expect(refusalsTold(refusals.slice(0, 1), last)).toBe("");
    expect(refusalsTold(refusals.slice(0, 1), { kind: "run_failed", why: "expected 2, got 3" })).toBe(
      `${HEAD}\n${told(1, "tests", "expected 2, got 3")}`,
    );
  });

  it("are one for the same check saying the same thing, and two when the check or what it printed differs", () => {
    const refusedBy = (attempt: number, gate: string, detail: string): FailedAttempt => ({
      attempt,
      by: "fake",
      stopped: { kind: "gate_failed", gate, detail },
    });
    const attempts: FailedAttempt[] = [
      refusedBy(1, "tests", "expected 2, got 3"),
      { attempt: 2, by: "fake", stopped: { kind: "run_failed", why: "it does not build" } },
      refusedBy(3, "tests", "expected 2, got 3"),
      refusedBy(4, "lint", "expected 2, got 3"),
      refusedBy(5, "tests", "expected 4, got 5"),
    ];
    expect(refusalsOf(attempts)).toEqual([
      { gate: "tests", detail: "expected 2, got 3" },
      { gate: "lint", detail: "expected 2, got 3" },
      { gate: "tests", detail: "expected 4, got 5" },
    ]);
  });

  it("are told to a run that starts the step again, between what became of the work and the diagnosis", () => {
    const refusals = [{ gate: "tests", detail: "expected 2, got 3" }];
    const { opening } = briefOf({ ...step, refusals, continues: { interrupted: false, clean: true } });
    expect(opening).toContain(
      `This folder is as it was before the step, and you start the step again.\n\n${HEAD}\n${told(1, "tests", "expected 2, got 3")}\n\nEnd with your report`,
    );
  });
});
