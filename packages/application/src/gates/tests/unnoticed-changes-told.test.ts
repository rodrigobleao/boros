import type { GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  ChecksWithTrunkReadApart,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../../testing/checked-projects.ts";
import { type RanCheck, tellOutcomeOfRanChecks } from "../../testing/checks.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, testApplication } from "../../testing/fakes.ts";
import {
  type RefusingShard,
  writeLogOfMutationJob,
  writeLogOfShard,
} from "../../testing/mutation-outputs.ts";
import { holdsPartOfPrintedKey, PRINTED_KEY } from "../../testing/printed-keys.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

const wrongChanges = { name: "mutation", command: ["make-them-again"] };

const namingIn = (project: ProjectConfig) =>
  ProjectConfigSchema.parse({ ...project, checks: { ...project.checks, wrongChanges } });

const NAMING = namingIn(PROJECT_CHECKED_ONCE_WHOLE);

async function deliverRefusedOnce(ran: readonly RanCheck[], project = NAMING) {
  const checks = new ChecksWithTrunkReadApart();
  checks.onChecks = (commit): GateOutcome =>
    checks.judged.length === 1 ? tellOutcomeOfRanChecks(commit, ran, project.checks) : { kind: "passed" };
  const world = new FakeWorld();
  world.onRun = ({ workspace: { path }, attempt }) => {
    world.memory.write(path, "src/price.ts", `written in the attempt ${attempt}\n`);
    return DONE;
  };
  const app = testApplication({ project, world, checks });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  const history = await historyOf(app, stream);
  const refusals = history.flatMap(({ body }) => (body.type === "GatesFailed" ? [body] : []));
  expect(refusals).toHaveLength(1);
  return { refusal: refusals[0], history };
}

const refusedBy = (name: string, why: string): RanCheck => ({ kind: "refused", name, why });

const ranOf = (shards: readonly RefusingShard[]): RanCheck[] => [
  { kind: "ended-well", name: "verify" },
  refusedBy("mutation", writeLogOfMutationJob(shards)),
  ...shards.map((shard) => refusedBy(`mutation shard ${shard.shard}`, writeLogOfShard(shard))),
];

const SHARDS = [
  { shard: 1, refused: ["src/price.ts:12 `round();` left out"] },
  { shard: 4, refused: ["src/price.ts:12 `sum < 0` with `<=` for `<`", "src/cart.ts:3 `add();` left out"] },
];

describe("a refusal by the check that makes wrong changes, in the log", () => {
  it("holds the lines of all its shards once, beside the detail", async () => {
    const { refusal } = await deliverRefusedOnce(ranOf(SHARDS));
    expect(refusal).toMatchObject({
      gate: "mutation",
      purpose: "change",
      detail: expect.stringContaining("\nsrc/cart.ts:3 `add();` left out\n"),
      unnoticedChanges: {
        kind: "lines",
        lines: [
          { path: "src/price.ts", line: 12, wrong: "`round();` left out; `sum < 0` with `<=` for `<`" },
          { path: "src/cart.ts", line: 3, wrong: "`add();` left out" },
        ],
      },
    });
  });

  it("holds the lines also when a step alone was judged", async () => {
    const { refusal } = await deliverRefusedOnce(ranOf(SHARDS), namingIn(PROJECT_CHECKED_AFTER_EVERY_STEP));
    expect(refusal).toMatchObject({ purpose: "step", unnoticedChanges: { kind: "lines" } });
  });

  it("holds how many lines there are when they are more than it can hold, though the detail is cut", async () => {
    const shards = [1, 2, 3].map((shard) => ({
      shard,
      refused: Array.from(
        { length: 9 },
        (_, index) => `src/part-${shard}.ts:${index + 1} \`${"x".repeat(150)}\``,
      ),
    }));
    const { refusal } = await deliverRefusedOnce(ranOf(shards));
    expect(refusal?.unnoticedChanges).toEqual({ kind: "too_many_lines", count: 27 });
  });

  it("says that the check was not alone", async () => {
    const { refusal } = await deliverRefusedOnce([
      ...ranOf(SHARDS),
      refusedBy("static", "a line is too long"),
    ]);
    expect(refusal?.unnoticedChanges).toEqual({ kind: "not_alone" });
  });

  it("says that the lines cannot be read, and holds no key, when one held a key", async () => {
    const refused = [
      `src/price.ts:12 \`sign("${PRINTED_KEY}")\` left out`,
      "src/cart.ts:3 `add();` left out",
    ];
    const { refusal, history } = await deliverRefusedOnce(ranOf([{ shard: 1, refused }]));
    expect(refusal?.unnoticedChanges).toEqual({ kind: "unreadable" });
    expect(holdsPartOfPrintedKey(JSON.stringify(history))).toBe(false);
  });

  it("has no such field in a project that does not name the check, or by another check", async () => {
    const unnamed = await deliverRefusedOnce(ranOf(SHARDS), PROJECT_CHECKED_ONCE_WHOLE);
    const byStatic = await deliverRefusedOnce([refusedBy("mutation-report", writeLogOfMutationJob(SHARDS))], {
      ...NAMING,
      checks: NAMING.checks && { ...NAMING.checks, certain: ["mutation-report"] },
    });
    for (const { refusal } of [unnamed, byStatic]) expect(refusal).not.toHaveProperty("unnoticedChanges");
  });
});
