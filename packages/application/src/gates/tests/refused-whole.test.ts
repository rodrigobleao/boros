import { type GateOutcome, PolicySchema } from "@boros/kernel";
import { expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps } from "../../testing/requests.ts";
import { readWholeChangeRefusedOnceSealed } from "../refused-whole.ts";

const ANSWERS: readonly GateOutcome[] = [
  { kind: "passed" },
  { kind: "could_not_run", gate: "mutation", detail: "no machine" },
  { kind: "failed", gate: "mutation", detail: "src/step-1.ts:1: survived" },
];

it.each([
  ["when nothing was refused before", 1],
  ["after a gate of this machine refused a step", 2],
])(
  "the run told of a refusal on top of the trunk that the remote could not judge at first is told every step, %s",
  async (_when, refusals) => {
    const world = new FakeWorld();
    const { repository } = world.memory;
    world.onRun = ({ step, attempt, workspace: { path } }) => {
      world.memory.write(path, `src/step-${step + 1}.ts`, `step ${step + 1}\nattempt ${attempt}\n`);
      return DONE;
    };
    world.onReview = () => {
      if (!repository.filesOf(world.trunk).has("notes.txt")) repository.land("notes.txt", "from elsewhere\n");
      return { verdict: "approve", findings: [] };
    };
    let hasGateRefused = refusals === 1;
    world.onGates = () => {
      if (hasGateRefused) return { kind: "passed" };
      hasGateRefused = true;
      return { kind: "failed", gate: "tests", detail: "1 failed", certain: true };
    };
    const checks = new ChecksWithTrunkReadApart();
    checks.onChecks = () => ANSWERS[checks.judged.length - 1] ?? { kind: "passed" };
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 2, review: { fromTier: "T0" } });
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, policy, checks, world });

    await plan(app, stream, twoSteps);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "could_not_run" });
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    const history = await historyOf(app, stream);
    const events = history.map(({ body }) => body.type);
    const refusedAt = events.lastIndexOf("GatesFailed");
    expect(events.filter((type) => type === "GatesFailed")).toHaveLength(refusals);
    const awaited = events.lastIndexOf("ChecksAwaited", refusedAt);
    expect(events.slice(awaited, awaited + 5)).toEqual([
      "ChecksAwaited",
      "GatesCouldNotRun",
      "StreamParked",
      "StreamResumed",
      "GatesFailed",
    ]);
    const readAfter = (count: number) =>
      readWholeChangeRefusedOnceSealed(PROJECT_CHECKED_ONCE_WHOLE, history.slice(0, count));
    for (let count = 0; count <= refusedAt; count++) expect(readAfter(count)).toBeUndefined();
    expect(readAfter(refusedAt + 1)).toEqual({ trunk: "main", plan: twoSteps });
    const { opening } = world.requests.filter(({ purpose }) => purpose === "implement").at(-1)?.brief ?? {};
    expect(opening).toContain(
      "The steps of the whole change, each one done and committed:\n1. Add the model\n2. Add the endpoint\n",
    );
    expect(opening).toContain("or changed the files they are in:\n1. Add the model\n");
  },
);
