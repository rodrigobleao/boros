import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { timesOfFakeGates } from "../testing/times-of-gates.ts";

const REFUSAL = {
  kind: "failed",
  gate: "tests",
  detail: "FAIL store.test.ts\nHook timed out in 10000ms.",
} as const;

const TOLD_OF_IT =
  "The check tests refused this change once, and passed when it ran again on the same files.";

/** Every change is read, so that what its reviewer is told can be seen. */
const allRead = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });
const believedAtOnce = PolicySchema.parse({ ...allRead, gates: { rerunsOnFailure: 0 } });

/**
 * Delivers a stream whose gates refuse the rounds given, counted from 1, and pass every other. With
 * `rebasedOnce` the trunk moves before the stream gets in, so its gates run again on the new base.
 */
async function delivered(
  refused: readonly number[],
  policy = allRead,
  rebasedOnce = false,
  project: ProjectConfig = TEST_PROJECT,
) {
  const app = testApplication({ policy, project });
  app.world.onGates = () => (refused.includes(app.world.rounds.length) ? REFUSAL : { kind: "passed" });
  let offered = 0;
  app.world.onIntegrate = () =>
    rebasedOnce && offered++ === 0 ? { kind: "rebased", head: FakeWorld.commit(99) } : undefined;
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const history = await historyOf(app, stream);
  return {
    app,
    events: history.map((event) => event.body),
    kinds: history.map((event) => event.body.type),
    runs: app.world.requests.filter((request) => request.purpose === "implement"),
    told: app.world.requests
      .filter((request) => request.purpose === "review")
      .map((request) => request.instructions),
  };
}

describe("a check that refuses the work once and passes when it is asked again", () => {
  it("costs the stream no run: the work was not wrong", async () => {
    const { app, kinds, runs } = await delivered([1]);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(runs).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "GatesAskedAgain")).toHaveLength(1);
    expect(kinds).not.toContain("GatesFailed");
    expect(kinds).not.toContain("StepRetryGranted");
  });

  it("is asked again as a round of its own, so the evidence of the refusal is kept", async () => {
    const { app, events } = await delivered([1]);

    const [first, second] = app.world.rounds;
    expect(app.world.rounds).toHaveLength(2);
    expect(second?.ref.id).not.toBe(first?.ref.id);
    expect(events).toContainEqual({
      type: "GatesAskedAgain",
      purpose: "step",
      gate: "tests",
      detail: REFUSAL.detail,
      times: timesOfFakeGates("tests"),
    });
  });

  it("is shown to the reviewer, with what it printed, to judge whether the change is behind it", async () => {
    const { told } = await delivered([1]);

    expect(told).toHaveLength(1);
    expect(told[0]).toContain(
      `${TOLD_OF_IT} The end of what it printed when it refused:\n${REFUSAL.detail}\n`,
    );
    expect(told[0]).toContain("Decide whether this change could be the cause");
  });
});

describe("a check that refuses the work again when it is asked again", () => {
  it("sends the work back to the agent, and the reviewer hears of no check that changed its mind", async () => {
    const { app, kinds, runs, told } = await delivered([1, 2]);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(runs).toHaveLength(2);
    expect(runs[1]?.brief.followUp).toContain("The check tests refused your work.");
    expect(kinds.filter((kind) => kind === "GatesAskedAgain")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    expect(told).toHaveLength(1);
    expect(told[0]).not.toContain("refused this change once");
  });

  it("counts at once when the policy says that a refusal is believed", async () => {
    const { kinds, runs } = await delivered([1], believedAtOnce);

    expect(runs).toHaveLength(2);
    expect(kinds).not.toContain("GatesAskedAgain");
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
  });
});

/** The project with two checks, of which the one named answers the same whenever it is asked about the same work. */
const withACertainCheck = (name: string) =>
  ProjectConfigSchema.parse({
    ...TEST_PROJECT,
    gates: [
      { name: "tests", command: ["run-the-tests"], certain: name === "tests" },
      { name: "mutation", command: ["try-it-wrong"], certain: name === "mutation" },
    ],
  });

describe("a check that the project says is certain of its answer", () => {
  it("is not asked again when it refuses: the work goes back to the agent at once", async () => {
    const { app, kinds, runs } = await delivered([1], allRead, false, withACertainCheck(REFUSAL.gate));

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(kinds).not.toContain("GatesAskedAgain");
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    expect(runs).toHaveLength(2);
    expect(app.world.rounds).toHaveLength(2);
  });

  it("leaves the other checks of the project to be asked again", async () => {
    const { kinds, runs } = await delivered([1], allRead, false, withACertainCheck("mutation"));

    expect(kinds.filter((kind) => kind === "GatesAskedAgain")).toHaveLength(1);
    expect(kinds).not.toContain("GatesFailed");
    expect(runs).toHaveLength(1);
  });

  it("is believed at once on a stream that was rebased too, and the stream goes back to the agent", async () => {
    const { app, kinds, runs } = await delivered([2], allRead, true, withACertainCheck(REFUSAL.gate));

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(kinds).not.toContain("GatesAskedAgain");
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    expect(runs).toHaveLength(2);
  });
});

describe("a change that no check refused", () => {
  it("is read by a reviewer who is told of no refusal", async () => {
    const { told } = await delivered([]);

    expect(told).toHaveLength(1);
    expect(told[0]).not.toContain("refused this change once");
    expect(told[0]).not.toContain("does not always give the same answer");
  });
});

describe("a stream that was rebased, and that a check refuses once on its new base", () => {
  it("still gets into the trunk: finished work is not given up for one refusal", async () => {
    // Round 1 judges the step. Round 2 judges the rebased stream, and refuses it. Round 3 is asked again.
    const { app, events, kinds } = await delivered([2], allRead, true);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "GatesAskedAgain", purpose: "integration" }),
    );
    expect(kinds).not.toContain("StreamParked");
  });

  it("is repaired where it is when the check refuses it again, by the same hands told that the trunk moved", async () => {
    const { app, events, kinds, runs } = await delivered([2, 3], allRead, true);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "StepRetryGranted",
        attempt: 2,
        feedback: { kind: "broken_after_rebase", gate: REFUSAL.gate, detail: REFUSAL.detail },
        rescue: false,
        clean: false,
      }),
    );
    // The branch is at the rebased commit already: the run goes on from it, and nothing is put on top again.
    expect(app.world.opened).toContain(`reopen ${stream}`);
    expect(app.world.opened).not.toContain(`replant ${stream}`);
    expect(runs).toHaveLength(2);
    const again = runs[1]?.brief;
    expect(again?.opening).toContain("Then the trunk took other work and moved under it");
    expect(again?.opening).toContain(
      `There the check tests refused it. The end of what the check printed:\n${REFUSAL.detail}`,
    );
  });

  it("is parked as broken after a rebase when it has no try left, and never enters the trunk", async () => {
    const once = PolicySchema.parse({ ...allRead, maxAttemptsPerStep: 1 });
    const { app, runs } = await delivered([2, 3], once, true);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "broken_after_rebase",
      detail: "The gate tests refused the stream once it was put on top of the trunk.",
    });
    expect(runs).toHaveLength(1);
  });
});
