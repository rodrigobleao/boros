import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { takeKeptVerdicts } from "../kept/taken-verdicts.ts";
import type { Mutant } from "../mutants/mutant.ts";
import { readPreparationPart } from "../preparation/preparation-file.ts";
import { OutcomesFileSchema } from "../runs/outcomes-file.ts";
import { findLargeChangeToPrepare, LEAST_SIZE_TO_PREPARE_IN_PARTS } from "../shards/large-change.ts";
import { targetsAskedOfShard } from "../shards/shard.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import { commitOfProjectFolder } from "../shared/since.ts";
import { commitProjectOfTest } from "../testing/commits.ts";
import { SEED_GIVEN } from "../testing/found.ts";
import { keepAsNoticed } from "../testing/kept-in-folder.ts";
import {
  CODE_WITH_ONE_TEST_FILE,
  changeJustLargeEnoughForParts,
  TEST_OF_ALMOST_ALL_WRONG_CHANGES,
} from "../testing/large-project.ts";
import {
  LINE_WITH_TIME_OF_BREAKING,
  leaveOutTimeOfRound,
  runMutationTool,
} from "../testing/mutation-tool.ts";
import { writePartThatReachesNothing } from "../testing/prepared-parts.ts";
import { makeProject, patchOf } from "../testing/projects.ts";
import { countIn, offeredIn } from "../verdict/offer.ts";

vi.setConfig({ testTimeout: 180_000 });

const top = mkdtempSync(join(tmpdir(), "boros-prepared-cli-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const COUNT = 100;

const STARTED = "started for names.ts";

let projects = 0;

function makeLargeProject(wrongChangesMore = 0) {
  const inside = join(top, `large-${++projects}`);
  const root = join(inside, "project");
  const starts = join(inside, "starts");
  const patch = join(inside, "change.patch");
  const folder = join(inside, "parts");
  const sample = changeJustLargeEnoughForParts(starts, wrongChangesMore);
  makeProject(root, sample);
  writeFileSync(patch, patchOf(sample));
  writeFileSync(starts, "");
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(patchOf(sample)), settings);
  const change = { root, patch: patchOf(sample), targets, settings, insideARun: false };
  const runToolOnProject = (...args: readonly string[]) => {
    writeFileSync(starts, "");
    const ended = runMutationTool(["--root", root, "--patch", patch, "--copies", "1", ...args]);
    return { ...ended, started: readFileSync(starts, "utf8").split("\n").filter(Boolean) };
  };
  const keep = (mutants: readonly Mutant[]) => {
    keepAsNoticed(root, folder, mutants, TEST_OF_ALMOST_ALL_WRONG_CHANGES);
    return takeKeptVerdicts({ root, offered: targets, settings, insideARun: false }, folder);
  };
  return { inside, root, folder, change, runToolOnProject, keep };
}

type LargeProject = ReturnType<typeof makeLargeProject>;

function writeMadeUpPartsFrom(first: number, { root, folder, change }: LargeProject): void {
  const large = findLargeChangeToPrepare(change, LEAST_SIZE_TO_PREPARE_IN_PARTS);
  if (large === undefined) throw new Error("The change was taken for a small one.");
  const commit = commitOfProjectFolder(root);
  for (let index = first; index <= COUNT; index += 1)
    writePartThatReachesNothing(
      join(folder, `part-${index}-of-${COUNT}.json`),
      { ...large, commit },
      {
        index,
        count: COUNT,
      },
    );
}

describe("the mutation tool asked to prepare a part of a change just large enough, and to use the parts", () => {
  it("runs the test files of that part once, writes the part, and a shard then runs none before it tries its own", () => {
    const project = makeLargeProject();
    const commit = commitProjectOfTest(project.root);
    const path = join(project.folder, "part-1-of-100.json");

    const preparing = project.runToolOnProject("--prepare", "1/100", "--prepared", project.folder);
    expect(preparing.printed.trimEnd().split("\n")).toEqual([
      "Mutation: part 1 of 100 of the preparation runs 1 of the 100 test files to run.",
      "Running the tests of the packages on the code as it is, in 1 copy, to see which code each one runs.",
      `Mutation: part 1 of 100 of the preparation is written in ${path}.`,
    ]);
    expect(preparing.status).toBe(0);
    expect(preparing.started).toEqual([STARTED]);
    expect(readdirSync(project.folder)).toEqual(["part-1-of-100.json"]);
    expect(readPreparationPart(path)).toMatchObject({
      kind: "read",
      part: {
        index: 1,
        count: 100,
        commit,
        tests: [
          {
            kind: "passing",
            file: TEST_OF_ALMOST_ALL_WRONG_CHANGES,
            inPackage: "packages/few",
            reached: new Set([`${CODE_WITH_ONE_TEST_FILE}:-1`]),
          },
        ],
      },
    });

    writeMadeUpPartsFrom(2, project);
    const outcomes = join(project.inside, "outcomes.json");
    const names = [2, 3].map((index) => {
      const folder = join(project.inside, `parts-of-shard-${index}`);
      cpSync(project.folder, folder, { recursive: true });
      const shard = project.runToolOnProject(
        ...["--shard", `${index}/100`, "--prepared", folder, "--outcomes", outcomes],
      );
      const lines = shard.printed.split("\n");
      expect(lines.slice(1, 4)).toEqual([
        `Mutation: shard ${index} of 100: 1 of the 100 wrong changes to try, in 1 files. The verdict comes last, at the end of what is printed: until then nothing is judged.`,
        expect.stringMatching(LINE_WITH_TIME_OF_BREAKING),
        expect.stringMatching(/^The round took \d+ s\.$/),
      ]);
      expect(lines.slice(5)).toEqual([
        "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one.",
        SEED_GIVEN,
        "",
      ]);
      expect(shard.status).toBe(0);
      const tried = OutcomesFileSchema.parse(JSON.parse(readFileSync(outcomes, "utf8")));
      expect(tried).toMatchObject([{ file: CODE_WITH_ONE_TEST_FILE, line: index, result: "noticed" }]);
      const onceBrokenAtItsTopAndOnceForTheWrongChange = [STARTED, STARTED];
      expect(shard.started).toEqual(onceBrokenAtItsTopAndOnceForTheWrongChange);
      expect(readdirSync(join(folder, "noticed"))).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
      return lines[0];
    });
    expect(names[0]).toMatch(/^Split of the wrong changes: [0-9a-f]{12}$/);
    expect(names[1]).toBe(names[0]);
  });

  it("prepares and splits what the kept verdicts leave, and takes a change that they make small for one", () => {
    const project = makeLargeProject(1);
    const { root, folder, change } = project;
    commitProjectOfTest(root);
    const mutants = change.targets.flatMap((target) => target.mutants);
    const { left } = project.keep(mutants.slice(0, 1));
    expect(countIn(left)).toBe(COUNT);

    const preparing = project.runToolOnProject("--prepare", "1/100", "--prepared", folder);
    expect([preparing.status, preparing.started]).toEqual([0, [STARTED]]);
    writeMadeUpPartsFrom(2, { ...project, change: { ...change, targets: left } });
    const { status, printed } = project.runToolOnProject("--shard", "100/100", "--prepared", folder);
    const lines = printed.trimEnd().split("\n");
    expect(lines.slice(0, 2)).toEqual([
      expect.stringMatching(/^Split of the wrong changes: [0-9a-f]{12}$/),
      "Mutation: shard 100 of 100: 1 of the 100 wrong changes to try, in 1 files. The verdict comes last, at the end of what is printed: until then nothing is judged.",
    ]);
    expect(lines).toContain(
      "Taken as noticed from the verdicts that earlier rounds kept: 1 wrong change of the whole change. Tried by this call: 1.",
    );
    expect(lines.at(-1)).toMatch(
      /^packages\/many\/src\/name\.ts:1 .*, in code that no test of its package runs$/,
    );
    expect(status).toBe(1);

    project.keep(mutants.slice(0, 2));
    expect(project.runToolOnProject("--prepare", "1/100", "--prepared", folder)).toMatchObject({
      status: 0,
      printed:
        "Mutation: nothing is prepared in parts for a small change, one with fewer than 100 wrong changes or fewer than 100 test files to run: each shard prepares by itself.\n",
      started: [],
    });
  });

  it("says why it uses none of the parts when they are refused, and does all else as without them", () => {
    const project = makeLargeProject();
    const { root, folder, change } = project;
    const index =
      Array.from({ length: COUNT }, (_, place) => place + 1).find((each) => {
        const { targets } = targetsAskedOfShard(change.targets, { index: each, count: COUNT }, false);
        return countIn(targets) === 1 && targets[0]?.file === CODE_WITH_ONE_TEST_FILE;
      }) ?? 0;
    const shard = ["--shard", `${index}/100`];
    const without = project.runToolOnProject(...shard);
    expect(without.status).toBe(0);
    expect(without.printed.split("\n")[0]).toBe(
      `Mutation: shard ${index} of 100: 1 of the 100 wrong changes to try, in 1 files. The verdict comes last, at the end of what is printed: until then nothing is judged.`,
    );
    expect(without.printed).toContain("Running the tests of the packages on the code as it is, in ");

    const commit = commitProjectOfTest(root);
    writeMadeUpPartsFrom(1, project);
    const seventh = join(folder, "part-7-of-100.json");
    const seventhPart = readFileSync(seventh);
    const expectRefused = (reason: string): void => {
      rmSync(join(folder, "noticed"), { recursive: true, force: true });
      const { status, printed, started } = project.runToolOnProject(...shard, "--prepared", folder);
      const [refusal, split, ...others] = leaveOutTimeOfRound(printed).split("\n");
      expect(refusal).toBe(`The prepared parts are not used, and this shard prepares by itself. ${reason}`);
      expect(split).toBe("Split of the wrong changes: hash");
      expect(others.join("\n")).toBe(leaveOutTimeOfRound(without.printed));
      expect(status).toBe(0);
      expect(started).toEqual(without.started);
    };

    rmSync(seventh);
    expectRefused(`The folder ${folder} lacks these of the 100 parts of the preparation: 7.`);
    writeFileSync(seventh, seventhPart);
    truncateSync(seventh, seventhPart.length - 1);
    expectRefused(`The file ${seventh} could not be read as JSON, as when it was cut short.`);
    writeFileSync(seventh, seventhPart);
    const next = commitProjectOfTest(root);
    expect(next).not.toBe(commit);
    expectRefused(
      `The file ${join(folder, "part-1-of-100.json")} holds a part made for the commit ${commit}, and the project is at ${next}.`,
    );
  });

  it("goes on by the hash, saying why, in a shard of a project that git names no commit for", () => {
    const { root, folder, change, runToolOnProject } = makeLargeProject();
    const count = 1_000;
    const isWithoutWrongChanges = (index: number): boolean =>
      targetsAskedOfShard(change.targets, { index, count }, false).targets.length === 0;
    const index = Array.from({ length: count }, (_, place) => place + 1).find(isWithoutWrongChanges);
    expect(runToolOnProject("--shard", `${index}/${count}`, "--prepared", folder)).toEqual({
      status: 0,
      printed: [
        `The prepared parts are not used, and this shard prepares by itself. Git names no commit that the project in ${root} is at, and parts are used only at the commit they were made at.`,
        "Split of the wrong changes: hash",
        `Mutation: shard ${index} of 1000 holds none of the 100 wrong changes to try: the other shards try them.\n`,
      ].join("\n"),
      usage: "",
      started: [],
    });
  });

  it("tells nothing and leaves no part when it cannot tell the commit of the project, or write in the folder", () => {
    const project = makeLargeProject();
    const { root, inside, folder } = project;
    const outcomes = join(inside, "outcomes.json");
    const outside = project.runToolOnProject(
      "--prepare",
      "1/100",
      "--prepared",
      folder,
      "--outcomes",
      outcomes,
    );
    expect(outside.printed).toMatch(/^Mutation: nothing can be told\. Command failed: git rev-parse HEAD\n/);
    expect(outside.status).toBe(2);
    expect(outside.started).toEqual([]);
    expect(existsSync(folder)).toBe(false);

    commitProjectOfTest(root);
    mkdirSync(join(folder, "part-1-of-50.json"), { recursive: true });
    const taken = project.runToolOnProject("--prepare", "1/50", "--prepared", folder, "--outcomes", outcomes);
    const lines = taken.printed.trimEnd().split("\n");
    expect(lines.slice(0, 2)).toEqual([
      "Mutation: part 1 of 50 of the preparation runs 2 of the 100 test files to run.",
      "Running the tests of the packages on the code as it is, in 1 copy, to see which code each one runs.",
    ]);
    expect(lines.at(-1)).toMatch(/^Mutation: nothing can be told\. EISDIR: /);
    expect(taken.status).toBe(2);
    expect(readdirSync(folder, { recursive: true })).toEqual(["part-1-of-50.json"]);
    expect(existsSync(outcomes)).toBe(false);
  });
});
