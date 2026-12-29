import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { joinPreparationParts } from "../preparation/joined-preparation.ts";
import { type ChangeOfProject, findLargeChangeToPrepare } from "../shards/large-change.ts";
import { preparePartOfLargeChange } from "../shards/prepare-part.ts";
import { type DealtByTime, dealToPreparedShard } from "../shards/prepared-shard.ts";
import { tryAll } from "../shards/round.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import { commitOfProjectFolder } from "../shared/since.ts";
import { commitProjectOfTest } from "../testing/commits.ts";
import {
  changeHeldByManyTests,
  FAILING_ONE_OF_MANY_TESTS,
  PASSING_ONES_OF_MANY_TESTS,
} from "../testing/many-tests.ts";
import { writePartThatReachesNothing } from "../testing/prepared-parts.ts";
import { makeProject, patchOf } from "../testing/projects.ts";
import { offeredIn } from "../verdict/offer.ts";

vi.setConfig({ testTimeout: 180_000 });

const top = mkdtempSync(join(tmpdir(), "boros-prepared-shards-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const starts = join(top, "starts");
const root = join(top, "project");
const sample = changeHeldByManyTests(starts);
makeProject(root, sample);
commitProjectOfTest(root);

const settings = settingsOf(root);
const patch = patchOf(sample);
const { targets } = offeredIn(root, changedLines(patch), settings);
const change: ChangeOfProject = { root, patch, targets, settings, insideARun: false };

const JUST_LARGE_ENOUGH = { wrongChanges: 3, testFiles: 5 };

const said: string[] = [];
const say = (line: string): void => {
  said.push(line);
};

beforeEach(() => {
  said.length = 0;
  writeFileSync(starts, "");
});

function startedTestFiles(): string[] {
  return readFileSync(starts, "utf8").split("\n").filter(Boolean).sort();
}

function preparePartIn(folder: string, index: number, count: number): Promise<void> {
  const asked = { part: { index, count }, folder };
  return preparePartOfLargeChange(change, asked, { say, mostCopies: 2 }, JUST_LARGE_ENOUGH);
}

function dealtByTime(folder: string, index: number, count: number): DealtByTime {
  const dealt = dealToPreparedShard(change, { shard: { index, count }, folder }, say, JUST_LARGE_ENOUGH);
  if (dealt === undefined) throw new Error(`The parts were not used: ${said.join("\n")}`);
  return dealt;
}

const [HOLDS_ONE, ONLY_RUNS, ONLY_LOADS, HOLDS_TWO] = PASSING_ONES_OF_MANY_TESTS;

describe("the parts of a preparation made by two calls, and the shards that use them", () => {
  it("try every wrong change once, by one split that both name, with no test file started on the code as it is", async () => {
    const folder = join(top, "not", "there", "yet");
    await preparePartIn(folder, 1, 2);
    expect(startedTestFiles()).toEqual([
      HOLDS_ONE,
      FAILING_ONE_OF_MANY_TESTS,
      FAILING_ONE_OF_MANY_TESTS,
      HOLDS_TWO,
    ]);
    expect(readdirSync(folder)).toEqual(["part-1-of-2.json"]);
    expect(said).toEqual([
      "Mutation: part 1 of 2 of the preparation runs 3 of the 5 test files to run.",
      expect.stringMatching(
        /^Running the tests of the packages on the code as it is, in (?:1 copy|2 copies), /,
      ),
      `Mutation: part 1 of 2 of the preparation is written in ${join(folder, "part-1-of-2.json")}.`,
    ]);
    writeFileSync(starts, "");
    await preparePartIn(folder, 2, 2);
    expect(startedTestFiles()).toEqual([ONLY_RUNS, ONLY_LOADS]);

    said.length = 0;
    writeFileSync(starts, "");
    const shards = [dealtByTime(folder, 1, 2), dealtByTime(folder, 2, 2)];
    const name = shards[0]?.name;
    expect(name).toMatch(/^[0-9a-f]{12}$/);
    expect(said).toEqual([`Split of the wrong changes: ${name}`, `Split of the wrong changes: ${name}`]);

    const results: string[][] = [];
    for (const { targets: own, preparation } of shards) {
      const ways = { say, mostCopies: 2, settings, insideARun: false, preparation };
      const { outcomes } = await tryAll(root, own, ways);
      results.push(outcomes.map(({ mutant, result }) => `${mutant.line} ${result}`));
    }
    expect(results.map((ofShard) => ofShard.length).sort()).toEqual([1, 2]);
    expect(results.flat().sort()).toEqual(["2 noticed", "5 unnoticed", "8 unreached"]);

    const started = startedTestFiles();
    expect(started).not.toContain(FAILING_ONE_OF_MANY_TESTS);
    const theQuickestAloneOnTheBrokenFileInEachShard = 2;
    const onTheWrongChangeNoticedByTheFirstTest = 1;
    const onTheWrongChangeThatTwoTestsLetPass = 2;
    expect(started).toHaveLength(
      theQuickestAloneOnTheBrokenFileInEachShard +
        onTheWrongChangeNoticedByTheFirstTest +
        onTheWrongChangeThatTwoTestsLetPass,
    );
  });

  it("names its split also when it holds no wrong change", () => {
    const folder = join(top, "more-parts-than-wrong-changes");
    const found = findLargeChangeToPrepare(change, JUST_LARGE_ENOUGH);
    if (found === undefined) throw new Error("The change was taken for a small one.");
    const large = { ...found, commit: commitOfProjectFolder(root) };
    for (const index of [1, 2, 3, 4])
      writePartThatReachesNothing(join(folder, `${index}.json`), large, { index, count: 4 });
    const joined = joinPreparationParts(folder, large, 4);
    const lines = [1, 2, 3, 4].map((index) => {
      const dealt = dealtByTime(folder, index, 4);
      return dealt.targets.flatMap(({ mutants }) => mutants.map(({ line }) => line));
    });
    expect(lines).toEqual([[2, 5, 8], [], [], []]);
    if (joined.kind === "refused") throw new Error(joined.reason);
    expect(new Set(said)).toEqual(new Set([`Split of the wrong changes: ${joined.name}`]));
    expect(said).toHaveLength(4);
  });

  it("are not used where git names no commit of the project, and the shard says so and splits by the hash", () => {
    const outsideGit = join(top, "outside-git");
    makeProject(outsideGit, sample);
    const asked = { shard: { index: 1, count: 2 }, folder: join(top, "parts") };
    const dealt = dealToPreparedShard({ ...change, root: outsideGit }, asked, say, JUST_LARGE_ENOUGH);
    expect(dealt).toBeUndefined();
    expect(said).toEqual([
      `The prepared parts are not used, and this shard prepares by itself. Git names no commit that the project in ${outsideGit} is at, and parts are used only at the commit they were made at.`,
      "Split of the wrong changes: hash",
    ]);
  });

  it.each([
    ["wrong change", { wrongChanges: 4, testFiles: 5 }],
    ["test file", { wrongChanges: 3, testFiles: 6 }],
  ])("prepare nothing and complain of nothing for a change one %s too small", async (_, least) => {
    const folder = join(top, "of-a-small-change");
    const asked = { part: { index: 1, count: 2 }, folder };
    await preparePartOfLargeChange(change, asked, { say, mostCopies: 2 }, least);
    const shard = { shard: { index: 1, count: 2 }, folder };
    expect(dealToPreparedShard(change, shard, say, least)).toBeUndefined();
    expect(said).toEqual([
      `Mutation: nothing is prepared in parts for a small change, one with fewer than ${least.wrongChanges} wrong changes or fewer than ${least.testFiles} test files to run: each shard prepares by itself.`,
      "Split of the wrong changes: hash",
    ]);
    expect(startedTestFiles()).toEqual([]);
    expect(existsSync(folder)).toBe(false);
  });
});
