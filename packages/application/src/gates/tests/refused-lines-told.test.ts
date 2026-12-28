import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { type RanCheck, tellOutcomeOfRanChecks } from "../../testing/checks.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, testApplication } from "../../testing/fakes.ts";
import {
  keepEndOfLog,
  type RefusingShard,
  WHAT_THE_MUTATION_TOOL_SAYS_TO_DO,
  writeLogOfMutationJob,
  writeLogOfShard,
} from "../../testing/mutation-outputs.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

async function deliverChangeRefusedOnceBy(ran: readonly RanCheck[], paths: readonly string[]) {
  const checks = new ChecksWithTrunkReadApart();
  checks.onChecks = (commit) =>
    checks.judged.length === 1 ? tellOutcomeOfRanChecks(commit, ran) : { kind: "passed" };
  const world = new FakeWorld();
  world.onRun = ({ workspace: { path }, attempt }) => {
    for (const file of paths) world.memory.write(path, file, `written in the attempt ${attempt}\n`);
    return DONE;
  };
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, world, checks });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  expect(checks.judged).toHaveLength(2);
  const refusals = (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "GatesFailed" ? [body] : [],
  );
  return { refusals, brief: world.requests.at(-1)?.brief };
}

const refusedBy = (name: string, why: string): RanCheck => ({ kind: "refused", name, why });

const shardsThatRefuse = (shards: readonly RefusingShard[]): RanCheck[] =>
  Array.from({ length: 16 }, (_, index) => {
    const name = `mutation shard ${index + 1}`;
    const refusing = shards.find(({ shard }) => shard === index + 1);
    return refusing ? refusedBy(name, writeLogOfShard(refusing)) : { kind: "ended-well", name };
  });

const timesToldIn = (text: string | undefined, words: string) => (text ?? "").split(words).length - 1;

describe("a change that the shards of the mutation gate refused together with the job that sums them up", () => {
  it("has its seven refused lines in the brief of the next run, each once, when four shards refused five files", async () => {
    const lines = {
      ladder: "src/ladder.ts:12 `climb();` left out",
      ladderEnd: "src/ladder.ts:120 `rung < last` with `<=` for `<`",
      analyst: "src/analyst.ts:7 `ask();` left out",
      analystAnswer: "src/analyst-answer.ts:31 `answer ?? none` as `answer`",
      report: "src/report.ts:88 `if (isLast)` taken as true",
      reportEnd: "src/report.ts:90 `count();` left out, in code that no test of its package runs",
      brief: "src/brief.ts:5 `join();` left out",
    };
    const shards = [
      { shard: 1, refused: [lines.ladder, lines.report] },
      { shard: 2, refused: [lines.analyst] },
      { shard: 3, refused: [lines.analystAnswer, lines.ladderEnd, lines.reportEnd] },
      { shard: 4, refused: [lines.brief] },
    ];
    const ran = [refusedBy("mutation", writeLogOfMutationJob(shards)), ...shardsThatRefuse(shards)];
    const paths = ["ladder", "analyst", "analyst-answer", "report", "brief"].map((name) => `src/${name}.ts`);

    const { refusals, brief } = await deliverChangeRefusedOnceBy(ran, paths);

    for (const text of [brief?.opening, brief?.followUp]) {
      for (const line of Object.values(lines)) expect(timesToldIn(text, `\n${line}\n`)).toBe(1);
      for (const line of Object.values(lines)) expect(timesToldIn(text, `${line.split(" ")[0]} `)).toBe(1);
      expect(timesToldIn(text, WHAT_THE_MUTATION_TOOL_SAYS_TO_DO)).toBe(1);
      for (const shard of [1, 2, 3, 4]) expect(text).toContain(`mutation shard ${shard}`);
      expect(text).not.toContain("mutation shard 5");
    }
    expect(refusals).toMatchObject([{ gate: "mutation", writtenBySteps: [0] }]);
  });

  it("has the line of each of sixteen shards in the brief of the next run, with the name and the end of the part of verify that failed", async () => {
    const shards = Array.from({ length: 16 }, (_, index) => ({
      shard: index + 1,
      refused: [`packages/shop/src/part-${index + 1}.ts:${100 + index} \`sell(${index});\` left out`],
    }));
    const end =
      " FAIL  packages/shop/src/cart.test.ts > the cart > sums its prices\nexpected 2, got 3\n ❯ packages/shop/src/part-1.ts:7:3";
    const ofVerify = keepEndOfLog([...Array.from({ length: 900 }, (_, index) => `passed ${index}`), end]);
    const logOfJob = writeLogOfMutationJob(shards);
    expect(logOfJob).toHaveLength(6_000);
    expect(logOfJob).not.toContain("Shard 1 of 16:");
    const ran = [
      ...shardsThatRefuse(shards),
      refusedBy("verify (tests, 2)", ofVerify),
      refusedBy("mutation", logOfJob),
    ];

    const { refusals, brief } = await deliverChangeRefusedOnceBy(ran, ["packages/shop/src/part-1.ts"]);

    for (const text of [brief?.opening, brief?.followUp]) {
      for (let index = 0; index < 16; index += 1) {
        const place = `packages/shop/src/part-${index + 1}.ts:${100 + index}`;
        expect(timesToldIn(text, `\n${place}`)).toBe(1);
        expect(timesToldIn(text, place)).toBe(1);
      }
      expect(text).toContain("\nThe check verify (tests, 2) refused the work:\n");
      expect(text).toContain(`\n${end}\n##[error]Process completed with exit code 1.\n`);
      expect(timesToldIn(text, WHAT_THE_MUTATION_TOOL_SAYS_TO_DO)).toBe(1);
    }
    expect(refusals).toMatchObject([{ gate: "mutation", writtenBySteps: [0] }]);
    expect(refusals[0]?.detail.length).toBeLessThanOrEqual(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
  });
});
