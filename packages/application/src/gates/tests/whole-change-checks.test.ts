import {
  type CommitId,
  EffectIdSchema,
  EffectSchema,
  type GateOutcome,
  MS_PER_MINUTE,
  type Plan,
  PlanSchema,
  type Policy,
  PolicySchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { recordTextOf } from "../../merge/change-text.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  ChecksWithTrunkReadApart,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../../testing/checked-projects.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { DONE } from "../../testing/endings.ts";
import {
  FakeWorld,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { FINDING } from "../../testing/record-logs.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps, until } from "../../testing/requests.ts";
import { carryOutChecks } from "../carry-out-gates.ts";

const FOLDER = `memory://${stream}`;
const WORK = `src/${stream}.ts`;
const threeSteps = PlanSchema.parse([
  ...twoSteps,
  { title: "Add the page", instructions: "Show the books." },
]);
const reviewed = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });
const asksAgainTwice = PolicySchema.parse({ ...reviewed, gates: { rerunsOnFailure: 2 } });
const refusal = { kind: "failed", gate: "mutation", detail: "survived: src/model.ts:12" } as const;
const doubt: GateOutcome = { kind: "failed", gate: "verify", detail: "timed out" };

type Parts = { project?: typeof PROJECT_CHECKED_ONCE_WHOLE; policy?: Policy; world?: FakeWorld };

async function deliver(steps: Plan, checks: ChecksWithTrunkReadApart, parts: Parts = {}) {
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, policy: reviewed, checks, ...parts });
  await plan(app, stream, steps);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  expect(checks.trunksRead).toEqual([app.world.trunk]);
  return app;
}

const eventsOf = async (app: TestApplication) => (await historyOf(app, stream)).map(({ body }) => body);

async function commitsSealed(app: TestApplication): Promise<CommitId[]> {
  return (await eventsOf(app)).flatMap((body) => (body.type === "StepSealed" ? [body.commit] : []));
}

async function roundsPassed(app: TestApplication) {
  return (await eventsOf(app)).filter((body) => body.type === "GatesPassed");
}

const orderOf = ({ world }: TestApplication) =>
  world.log.flatMap((line) => /^(gates|commit|offer|review|merge)/.exec(line)?.[0] ?? []);

const onTrunk = { trunkUnder: FakeWorld.commit(0) };
const passedHere = { type: "GatesPassed", purpose: "step", gates: ["tests"], times: expect.any(Array) };
const passedWhole = { type: "GatesPassed", purpose: "change", gates: ["tests"], remote: true };

function answeringInOrder(...answers: readonly GateOutcome[]): ChecksWithTrunkReadApart {
  const checks = new ChecksWithTrunkReadApart();
  checks.onChecks = () => answers[checks.judged.length - 1] ?? { kind: "passed" };
  return checks;
}

function worldWhereOnlyFirstRunWrites(): FakeWorld {
  const world = new FakeWorld();
  let written: string | undefined;
  world.onRun = () => {
    written ??= world.memory.read(FOLDER, WORK);
    world.memory.write(FOLDER, WORK, written ?? "");
    return DONE;
  };
  return world;
}

describe("a stream of three steps whose project names checks at its remote", () => {
  it("has the forge asked once, about the commit of its last seal, before the review, and no step says that the remote passed", async () => {
    const checks = new ChecksWithTrunkReadApart();
    const app = await deliver(threeSteps, checks);
    const step = ["gates", "commit"];
    expect(orderOf(app)).toEqual([...step, ...step, ...step, "offer", "review", "merge"]);
    const sealed = (await commitsSealed(app)).at(-1);
    expect(checks.judged).toEqual([sealed]);
    expect(app.world.candidates.offered).toEqual([sealed]);
    const candidates = app.world.candidates.taken.map(({ commit }) => commit);
    expect(await roundsPassed(app)).toStrictEqual([
      ...candidates.map((commit) => ({ ...passedHere, commit })),
      { ...passedWhole, ...onTrunk, commit: sealed },
    ]);
  });

  it("has it asked after every step when the project says so, and no fourth time about the files that just passed", async () => {
    const checks = new ChecksWithTrunkReadApart();
    const app = await deliver(threeSteps, checks, { project: PROJECT_CHECKED_AFTER_EVERY_STEP });

    const step = ["gates", "offer", "commit"];
    expect(orderOf(app)).toEqual([...step, ...step, ...step, "review", "merge"]);
    const candidates = app.world.candidates.taken.map(({ commit }) => commit);
    expect(checks.judged).toEqual(candidates);
    expect(await roundsPassed(app)).toStrictEqual([
      ...candidates.map((commit) => ({ ...passedWhole, ...onTrunk, purpose: "step", commit })),
      { ...passedWhole, commit: (await commitsSealed(app)).at(-1) },
    ]);
  });

  it("has the record of its change say the gates and the checks, on the commit that was sealed", async () => {
    const app = await deliver(threeSteps, new ChecksWithTrunkReadApart());
    const sealed = (await commitsSealed(app)).at(-1);

    expect(recordTextOf(PROJECT_CHECKED_ONCE_WHOLE, stream, await historyOf(app, stream)).body).toContain(
      `- The gates of the project that passed at the commit ${sealed}: \`tests\`.\n- The checks at its remote: passed.\n`,
    );
  });
});

describe("a committed change that goes back to a run", () => {
  const ONCE_BEFORE_AND_ONCE_AFTER_THE_ANSWER = [
    ...["gates", "commit", "gates", "commit", "offer", "review"],
    ...["gates", "commit", "offer", "review", "merge"],
  ];

  it("is asked about once more after the step that answers a review is sealed, and enters with no other question", async () => {
    const world = new FakeWorld();
    world.onReview = ({ attempt }) =>
      attempt === 1 ? { verdict: "reject", findings: [FINDING] } : { verdict: "approve", findings: [] };
    const checks = new ChecksWithTrunkReadApart();
    const app = await deliver(twoSteps, checks, { world });

    expect(orderOf(app)).toEqual(ONCE_BEFORE_AND_ONCE_AFTER_THE_ANSWER);
    expect(checks.judged).toEqual((await commitsSealed(app)).slice(1));
  });

  it("is asked about once more after the step that settles a clash with the trunk is sealed", async () => {
    const world = new FakeWorld();
    const { repository } = world.memory;
    world.onReview = () => {
      if (repository.trunk === FakeWorld.commit(0)) repository.land(WORK, "from elsewhere\n");
      return { verdict: "approve", findings: [] };
    };
    const checks = new ChecksWithTrunkReadApart();
    const app = await deliver(twoSteps, checks, { world });

    expect(orderOf(app)).toEqual(ONCE_BEFORE_AND_ONCE_AFTER_THE_ANSWER);
    expect(checks.judged).toEqual((await commitsSealed(app)).slice(1));
  });

  it("is asked about once more after the step that answers a refusal of the remote is sealed, by a run that is told of the whole change", async () => {
    const checks = answeringInOrder(refusal);
    const app = await deliver(twoSteps, checks);

    const beforeItsReview = ["gates", "commit", "gates", "commit", "offer"];
    expect(orderOf(app)).toEqual([...beforeItsReview, "gates", "commit", "offer", "review", "merge"]);
    expect(checks.judged).toEqual((await commitsSealed(app)).slice(1));
    expect(await eventsOf(app)).toContainEqual({
      ...onTrunk,
      type: "GatesFailed",
      purpose: "change",
      gate: "mutation",
      detail: refusal.detail,
    });
    const answer = app.world.requests.filter(({ purpose }) => purpose === "implement")[2];
    expect(answer?.brief.opening).toContain(
      `judged the whole change, and the check mutation refused it. The end of what the check printed:\n${refusal.detail}`,
    );
  });
});

describe("the commit that the remote is asked about when it is asked again about a whole change", () => {
  it("holds the sealed files alone, and is another one each time, whatever was written in the workspace since", async () => {
    const world = new FakeWorld();
    const checks = answeringInOrder(doubt, doubt);
    const { onChecks } = checks;
    checks.onChecks = (commit) => {
      world.memory.write(FOLDER, WORK, `written after the question ${checks.judged.length}\n`);
      world.memory.write(FOLDER, "late.txt", "nobody was shown this\n");
      return onChecks(commit);
    };
    const app = await deliver(twoSteps, checks, { world, policy: asksAgainTwice });

    const sealed = (await commitsSealed(app)).at(-1);
    const [first, ...renewed] = checks.judged;
    expect(first).toBe(sealed);
    expect(renewed).toHaveLength(2);
    expect(new Set(checks.judged).size).toBe(3);
    const { repository } = world.memory;
    for (const commit of renewed) expect(repository.filesOf(commit)).toEqual(repository.filesOf(world.trunk));
    expect(repository.filesOf(world.trunk).has("late.txt")).toBe(false);
    expect((await roundsPassed(app)).at(-1)).toStrictEqual({ ...passedWhole, ...onTrunk, commit: sealed });
    expect(world.rounds).toHaveLength(2);
  });

  it("is another one each time the stream is taken up again after a forge that judged nothing", async () => {
    const clock = handClock();
    const checks = new ChecksWithTrunkReadApart();
    checks.onChecks = () => {
      if (checks.judged.length <= 6) throw new Error("No check was started for the commit.");
      return { kind: "passed" };
    };
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks, clock });
    await plan(app, stream, twoSteps);
    for (const _stop of ["first", "second"]) {
      await runPastPauses(app, clock);
      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
      clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    }
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [sealed, renewed, last] = [checks.judged[0], checks.judged[3], checks.judged[6]];
    if (!sealed || !renewed || !last) throw new Error("The checks were not asked seven times.");
    expect(checks.judged).toEqual([sealed, sealed, sealed, renewed, renewed, renewed, last]);
    expect(new Set([sealed, renewed, last]).size).toBe(3);
    const { repository } = app.world.memory;
    expect(repository.filesOf(renewed)).toEqual(repository.filesOf(sealed));
    expect(repository.filesOf(last)).toEqual(repository.filesOf(sealed));
  });

  it("is another one when the step that answers a refusal changes no file and is sealed at the commit that was refused", async () => {
    const checks = answeringInOrder(refusal);
    const world = worldWhereOnlyFirstRunWrites();
    const app = await deliver(twoSteps, checks, { world });

    const [ofFirstStep, ...later] = await commitsSealed(app);
    expect(later).toEqual([ofFirstStep, ofFirstStep]);
    const [refused, passed, ...others] = checks.judged;
    if (!refused || !passed) throw new Error("The checks were not asked twice.");
    expect(others).toEqual([]);
    expect(refused).toBe(ofFirstStep);
    expect(passed).not.toBe(refused);
    expect(world.memory.repository.filesOf(passed)).toEqual(world.memory.repository.filesOf(refused));
  });
});

describe("a stream whose project does not name checks at its remote", () => {
  it("waits for none after its last seal, and says nothing of them", async () => {
    const checks = new ChecksWithTrunkReadApart();
    const app = testApplication({ project: TEST_PROJECT, checks });
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await eventsOf(app)).map(({ type }) => type)).not.toContain("ChecksAwaited");
    const candidates = app.world.candidates.taken.map(({ commit }) => commit);
    expect(await roundsPassed(app)).toStrictEqual(candidates.map((commit) => ({ ...passedHere, commit })));
    expect([checks.judged, checks.trunksRead]).toEqual([[], []]);
  });

  it("goes on with the gates alone when the project stops naming them while the stream waits for those of its whole change", async () => {
    const parts = { store: new MemoryStore(), world: new FakeWorld() };
    const never = new ChecksWithTrunkReadApart();
    never.holdNext(1);
    const waiting = testApplication({ ...parts, checks: never, project: PROJECT_CHECKED_ONCE_WHOLE });
    await plan(waiting, stream, twoSteps);
    void runUntilIdle(waiting);
    await until(() => never.judged.length === 1);

    const checks = new ChecksWithTrunkReadApart();
    const app = testApplication({ ...parts, checks, project: TEST_PROJECT, ids: sequentialIds("second") });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(checks.judged).toEqual([]);
    expect((await roundsPassed(app)).at(-1)).toStrictEqual({
      type: "GatesPassed",
      purpose: "change",
      gates: ["tests"],
    });
  });
});

it("asks nothing about the whole change of a stream of which no step is sealed", async () => {
  const checks = new ChecksWithTrunkReadApart();
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks });
  await plan(app, stream, oneStep);
  const pending = {
    id: EffectIdSchema.parse("checks-of-the-change"),
    stream,
    origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
    effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 5, purpose: "change" }),
  };

  await expect(
    carryOutChecks(app, PROJECT_CHECKED_ONCE_WHOLE, pending, { purpose: "change", ask: 5 }),
  ).rejects.toThrow("No step of the stream stream-1 is sealed.");
  expect(checks.judged).toEqual([]);
});
