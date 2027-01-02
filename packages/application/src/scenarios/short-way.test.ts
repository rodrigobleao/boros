import { type GateOutcome, VARIABLE_OF_WRONG_CHANGES } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { callsIn } from "../testing/deaths.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import { workOnStream } from "../testing/owed-rounds.ts";
import { historyOf, statusOf, stream } from "../testing/requests.ts";
import {
  kindsSinceMend,
  logSinceMend,
  roundsOfWrongChanges,
  shopAskedAfterEveryStep,
  shopWhereMend,
  waysOfMendsIn,
  wentWhole,
} from "../testing/shop-with-short-mend.ts";
import {
  isRoundOfWrongChanges,
  PROJECT_WITH_SHORT_MENDS,
  TEST_OF_MEND,
  WRONG_CHANGES_AGAIN,
} from "../testing/short-mends.ts";
import { timesOfFakeGates } from "../testing/times-of-gates.ts";

describe("a mend that only adds to tests, when each wrong change is noticed here", () => {
  it("goes to its review with nothing sent, and the remote is asked once, before the trunk", async () => {
    const { world, checks, app } = shopWhereMend();
    await workOnStream(app);

    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([{ kind: "short" }]);
    expect(logSinceMend(app)).toEqual([
      "gates stream-1",
      "gates stream-1",
      "commit stream-1 step 0",
      "review stream-1 round 1",
      "offer stream-1",
      "remote",
      "merge stream-1",
    ]);
    expect((await kindsSinceMend(app)).slice(0, 4)).toEqual([
      "MendWent",
      "GatesPassed",
      "StepSealed",
      "ChangeAssessed",
    ]);
    expect(checks.judged).toEqual([checks.judged[0], world.trunk]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: world.trunk });
  });

  it("sends nothing of its step either in a project that asks the remote after every step", async () => {
    const { checks, app } = shopAskedAfterEveryStep();
    await workOnStream(app);

    expect(logSinceMend(app).slice(0, 4)).toEqual([
      "gates stream-1",
      "gates stream-1",
      "commit stream-1 step 0",
      "review stream-1 round 1",
    ]);
    expect((await kindsSinceMend(app)).slice(0, 3)).toEqual(["MendWent", "GatesPassed", "StepSealed"]);
    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([{ kind: "short" }]);
    expect(checks.judged).toHaveLength(3);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is reported as passed by the gates of this machine on its candidate, and by nothing else", async () => {
    const { world, app } = shopWhereMend();
    await workOnStream(app);
    const passes = (await historyOf(app, stream)).flatMap(({ body }) =>
      body.type === "GatesPassed" && body.purpose === "step" ? [body] : [],
    );
    expect(passes.at(-1)).toStrictEqual({
      type: "GatesPassed",
      purpose: "step",
      commit: world.candidates.taken.at(-1)?.commit,
      gates: ["tests"],
      times: timesOfFakeGates("tests"),
    });
  });

  it("is tried in a round of its own that is held as the gates, told the refused lines and the changed files", async () => {
    const environment = { STORE_DIR: "/caches/store", [VARIABLE_OF_WRONG_CHANGES]: "of the project" };
    const setup = [{ name: "install", command: ["pnpm", "install"] }];
    const project = ProjectConfigSchema.parse({ ...PROJECT_WITH_SHORT_MENDS, environment, setup });
    const { world, wrongChangesSeen, app } = shopWhereMend({}, { project });
    await workOnStream(app);

    const [round, ...others] = roundsOfWrongChanges(app);
    const gates = world.rounds[world.rounds.findIndex(isRoundOfWrongChanges) - 1];
    if (!round || !gates) throw new Error("The wrong changes were not made again after the gates.");
    expect(others).toEqual([]);
    const told = round.environment[VARIABLE_OF_WRONG_CHANGES] ?? "";
    expect(JSON.parse(told)).toStrictEqual({
      refusedLines: [{ path: "src/stream-1.ts", line: 3, wrong: "`round();` left out" }],
      changedPaths: [TEST_OF_MEND],
    });
    expect(round).toStrictEqual({
      ...gates,
      ref: { stream, id: `${gates.ref.id}-wrong-changes` },
      gates: [{ ...WRONG_CHANGES_AGAIN, certain: false }],
      environment: { STORE_DIR: "/caches/store", [VARIABLE_OF_WRONG_CHANGES]: told },
    });
    expect(gates.gates.map(({ name }) => name)).toEqual(["install", "tests"]);
    expect(wrongChangesSeen).toMatchObject([{ [VARIABLE_OF_WRONG_CHANGES]: told }]);
  });

  it("is tried in the container of a project that has one, on the copy that its gates judged", async () => {
    const container = { image: "shop-checks:3", prepare: [["pnpm", "install", "--offline"]] };
    const project = ProjectConfigSchema.parse({ ...PROJECT_WITH_SHORT_MENDS, container });
    const { world, app } = shopWhereMend({}, { project });
    await workOnStream(app);

    expect(roundsOfWrongChanges(app)).toMatchObject([
      { inContainer: { container, tree: "memory://stream-1/tree" } },
    ]);
    expect(world.opened.filter((opened) => opened.startsWith("export"))).toHaveLength(2);
  });
});

describe("a mend that the gates of this machine refuse", () => {
  it("is answered as any step, stays open, and goes short once they pass on a later try", async () => {
    const { world, app } = shopWhereMend({ mendingRuns: [2, 3] });
    const { onGate } = world;
    let gatesOfMend = 0;
    world.onGate = (gate, seen, request) => {
      if (runsOfSteps(app).length === 2 && !isRoundOfWrongChanges(request)) {
        gatesOfMend += 1;
        return { kind: "refused", printed: "1 test failed" };
      }
      return onGate(gate, seen, request);
    };
    await workOnStream(app);

    expect(gatesOfMend).toBe(1);
    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([{ kind: "short" }]);
    expect(roundsOfWrongChanges(app)).toHaveLength(1);
  });
});

describe("a stream with no short mend open", () => {
  it("makes not one call more, whatever command its project names", async () => {
    const callsOf = async (project: ProjectConfig) => {
      const { checks, app } = shopWhereMend({}, { project });
      checks.onChecks = () => ({ kind: "passed" });
      const calls = await callsIn(app, workOnStream);
      expect(app.world.rounds).toHaveLength(1);
      return calls;
    };
    expect(await callsOf(PROJECT_WITH_SHORT_MENDS)).toBe(await callsOf(PROJECT_CHECKED_ONCE_WHOLE));
  });
});

describe("a short mend that the remote refuses in the round it owed", () => {
  it("goes the whole way from there, and is judged there again before it is at the trunk", async () => {
    const refusalWhenOwed: GateOutcome = { kind: "failed", gate: "static", detail: "src/stream-1.ts:1" };
    const { world, checks, app } = shopWhereMend({ refusalWhenOwed });
    await workOnStream(app);

    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([{ kind: "short" }, wentWhole("round_owed")]);
    expect(roundsOfWrongChanges(app)).toHaveLength(1);
    expect(logSinceMend(app)).toEqual([
      "gates stream-1",
      "commit stream-1 step 0",
      "offer stream-1",
      "remote",
      "review stream-1 round 1",
      "merge stream-1",
    ]);
    expect(checks.judged).toEqual([checks.judged[0], checks.judged[1], world.trunk]);
  });
});
