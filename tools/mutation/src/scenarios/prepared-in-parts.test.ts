import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it, vi } from "vitest";
import { joinPreparationParts } from "../preparation/joined-preparation.ts";
import { findTestsOfChange, prepareRound } from "../preparation/preparation.ts";
import { writePreparationPart } from "../preparation/preparation-file.ts";
import { testsOfPart } from "../preparation/preparation-part.ts";
import type { Preparation, Round } from "../runs/outcome.ts";
import { tryAll } from "../shards/round.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import {
  CODE_FILE_OF_MANY_TESTS,
  changeHeldByManyTests,
  FAILING_ONE_OF_MANY_TESTS,
  PASSING_ONES_OF_MANY_TESTS,
} from "../testing/many-tests.ts";
import { makeProject, patchOf } from "../testing/projects.ts";
import { CODE_OF_BOTH_PACKAGES } from "../testing/two-packages.ts";
import { offeredIn } from "../verdict/offer.ts";

vi.setConfig({ testTimeout: 180_000 });

const top = mkdtempSync(join(tmpdir(), "boros-prepared-in-parts-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const starts = join(top, "starts");
const root = join(top, "project");
const sample = changeHeldByManyTests(starts);
makeProject(root, sample);

const settings = settingsOf(root);
const patch = patchOf(sample);
const { targets } = offeredIn(root, changedLines(patch), settings);
const { toRun: tests } = findTestsOfChange(root, targets, settings, false);
const change = { commit: CommitIdSchema.parse("c".repeat(40)), patch, targets, tests };
const ways = { say: () => {}, mostCopies: 2, settings };

async function countStartsWhile(work: () => Promise<void>): Promise<Record<string, number>> {
  writeFileSync(starts, "");
  await work();
  const started = readFileSync(starts, "utf8").split("\n").filter(Boolean);
  return Object.fromEntries(
    [...Map.groupBy(started, (file) => file)].map(([file, times]) => [file, times.length]),
  );
}

async function prepareInParts(count: number) {
  const folder = join(top, `in-${count}`);
  const startsOfFiles = await countStartsWhile(async () => {
    for (let index = 1; index <= count; index += 1) {
      const place = { index, count };
      const prepared = await prepareRound(root, targets, testsOfPart(tests, place), ways);
      mkdirSync(join(folder, String(index)), { recursive: true });
      writePreparationPart(join(folder, String(index), "part.json"), change, place, prepared);
    }
  });
  const joined = joinPreparationParts(folder, change, count);
  if (joined.kind === "refused") throw new Error(joined.reason);
  return { startsOfFiles, preparation: joined.preparation };
}

function withoutTimesAndOutputs(preparation: Preparation) {
  return preparation.map((test) => {
    const { kind, file, inPackage } = test;
    return kind === "passing" ? { kind, file, inPackage, reached: test.reached } : { kind, file, inPackage };
  });
}

function reachedBodiesOf(...names: readonly string[]): Set<string> {
  const bodies = names.map(
    (name) => CODE_OF_BOTH_PACKAGES.indexOf("{", CODE_OF_BOTH_PACKAGES.indexOf(name)) + 1,
  );
  return new Set([-1, ...bodies].map((scope) => `${CODE_FILE_OF_MANY_TESTS}:${scope}`));
}

function resultsWithoutNoticingTest({ outcomes }: Round) {
  return outcomes.map(({ mutant, result }) => ({ mutant, result }));
}

const [HOLDS_ONE, ONLY_RUNS, ONLY_LOADS, HOLDS_TWO] = PASSING_ONES_OF_MANY_TESTS;

describe("a preparation made in parts over a project with a real runner", () => {
  it("says the same as one whole preparation, and runs each test file that passes once over all parts", async () => {
    const whole = await prepareRound(root, targets, tests, ways);
    expect(withoutTimesAndOutputs(whole)).toEqual([
      { kind: "passing", file: HOLDS_ONE, inPackage: "", reached: reachedBodiesOf("held") },
      { kind: "passing", file: ONLY_RUNS, inPackage: "", reached: reachedBodiesOf("loose") },
      { kind: "failing", file: FAILING_ONE_OF_MANY_TESTS, inPackage: "" },
      { kind: "passing", file: ONLY_LOADS, inPackage: "", reached: reachedBodiesOf() },
      { kind: "passing", file: HOLDS_TWO, inPackage: "", reached: reachedBodiesOf("held", "loose") },
    ]);

    for (const count of [1, 2, 3]) {
      const { preparation, startsOfFiles } = await prepareInParts(count);
      expect(withoutTimesAndOutputs(preparation), `${count} parts`).toEqual(withoutTimesAndOutputs(whole));
      for (const test of preparation) {
        if (test.kind === "passing") expect(Number.isInteger(test.ms), test.file).toBe(true);
        else expect(test.output).toContain("the code as it is");
      }
      expect(startsOfFiles, `${count} parts`).toEqual({
        [HOLDS_ONE]: 1,
        [ONLY_RUNS]: 1,
        [ONLY_LOADS]: 1,
        [HOLDS_TWO]: 1,
        [FAILING_ONE_OF_MANY_TESTS]: 2,
      });
    }
  });

  it("gives a round the results of a round that prepares for itself, each noticed by a test that holds the code", async () => {
    const { preparation } = await prepareInParts(2);
    const tryChange = (given: Preparation | undefined) =>
      tryAll(root, targets, { ...ways, insideARun: false, preparation: given });
    const given = await tryChange(preparation);
    expect(given.outcomes.map(({ mutant, result }) => [mutant.line, result])).toEqual([
      [2, "noticed"],
      [5, "unnoticed"],
      [8, "unreached"],
    ]);
    const byItself = await tryChange(undefined);
    expect(resultsWithoutNoticingTest(given)).toEqual(resultsWithoutNoticingTest(byItself));
    for (const { outcomes } of [given, byItself])
      expect([HOLDS_ONE, HOLDS_TWO]).toContain(Reflect.get(Object(outcomes[0]), "noticedBy"));
    expect(given.unheld).toEqual(byItself.unheld);
    expect(given.failing.map(({ file }) => file)).toEqual([FAILING_ONE_OF_MANY_TESTS]);
    expect(byItself.failing.map(({ file }) => file)).toEqual([FAILING_ONE_OF_MANY_TESTS]);
  });
});
