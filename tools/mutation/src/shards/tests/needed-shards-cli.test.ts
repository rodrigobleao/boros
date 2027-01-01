import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { commitProjectOfTest } from "../../testing/commits.ts";
import { keepAsNoticed, listWrongChangesOfPatch } from "../../testing/kept-in-folder.ts";
import { runMutationTool } from "../../testing/mutation-tool.ts";
import { makeProject, patchOf, type Sample, TOLD, told } from "../../testing/projects.ts";
import { addingAll, LOCK_THAT_NAMES_VITEST, namesCode, writeIn } from "../../testing/shop.ts";

vi.setConfig({ testTimeout: 60_000 });

const top = mkdtempSync(join(tmpdir(), "boros-needed-shards-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const CODE = "src/names.ts";
const TEST = "src/names.test.ts";

function testThatLeavesATrace(trace: string): string {
  return `import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
writeFileSync(${JSON.stringify(trace)}, "a test file was started");
const names = await import("./names.ts");
it("holds the names", () => {
  expect(Object.entries(names)).toEqual(Object.keys(names).map((name) => [name, name.toLowerCase()]));
});
`;
}

function makeChange({ vitestIn = [], ...sample }: Sample) {
  const inside = mkdtempSync(join(top, "change-"));
  const root = join(inside, "project");
  const patch = join(inside, "change.patch");
  makeProject(root, { ...sample, vitestIn });
  writeFileSync(patch, patchOf(sample));
  return { inside, root, patch, asPatch: ["--root", root, "--patch", patch] };
}

function sampleOfNames(count: number, trace = join(top, "no-trace")): Sample {
  return {
    files: {
      "package.json": '{ "name": "one", "private": true, "type": "module" }\n',
      [CODE]: namesCode(count),
      [TEST]: testThatLeavesATrace(trace),
    },
    changed: [CODE],
  };
}

function answerOf(wrongChanges: number, needed: number) {
  const printed = `Wrong changes that the change offers: ${wrongChanges}\nShards that the change needs: ${needed}\n`;
  return { status: 0, printed, usage: "" };
}

function nothingToldFor(sentence: string) {
  return { status: 2, printed: `Mutation: nothing can be told. ${sentence}\n`, usage: "" };
}

describe("the mutation tool asked how many of the started shards a change needs", () => {
  it("prints the wrong changes and the shards, starts no test file, writes no outcome and ends with 0", () => {
    const trace = join(top, "trace");
    const { inside, asPatch } = makeChange({ ...sampleOfNames(3, trace), vitestIn: [""] });
    const outcomes = join(inside, "outcomes.json");

    expect(runMutationTool([...asPatch, "--needed-of", "16", "--outcomes", outcomes])).toEqual(
      answerOf(3, 2),
    );
    expect(readFileSync(outcomes, "utf8")).toBe("[]");
    expect(existsSync(trace)).toBe(false);

    const tried = runMutationTool([...asPatch, "--copies", "1", "--shard", "1/1"]);
    expect(tried.printed).toContain(
      "Mutation: shard 1 of 1: 3 of the 3 wrong changes to try, in 1 files. The verdict comes last, at the end of what is printed: until then nothing is judged.\n",
    );
    expect(existsSync(trace)).toBe(true);
  });

  it("counts what the change offers before --most leaves any out, in a project where nothing is installed", () => {
    const { root, asPatch } = makeChange(sampleOfNames(161));

    expect(existsSync(join(root, "node_modules"))).toBe(false);
    expect(runMutationTool([...asPatch, "--needed-of", "16"])).toEqual(answerOf(161, 3));
    expect(runMutationTool([...asPatch, "--needed-of", "16", "--most", "1"])).toEqual(answerOf(161, 3));
    expect(runMutationTool([...asPatch, "--needed-of", "1"])).toEqual(answerOf(161, 1));
  });

  it("gives one answer for a patch, for the file that BOROS_PATCH names and since a commit", () => {
    const { root, patch, asPatch } = makeChange(sampleOfNames(161));
    rmSync(join(root, CODE));
    const start = commitProjectOfTest(root);
    writeIn(root, CODE, namesCode(161));
    const sinceStart = ["--root", root, "--since", start, "--needed-of", "16"];

    expect(runMutationTool(sinceStart)).toEqual(answerOf(161, 3));
    commitProjectOfTest(root);
    expect(runMutationTool(sinceStart)).toEqual(answerOf(161, 3));
    expect(runMutationTool([...asPatch, "--needed-of", "16"])).toEqual(answerOf(161, 3));
    expect(runMutationTool(["--root", root, "--needed-of", "16"], { BOROS_PATCH: patch })).toEqual(
      answerOf(161, 3),
    );
  });

  it("leaves out the files that the project says are not tried", () => {
    const { asPatch } = makeChange(told(2, TOLD));

    expect(runMutationTool([...asPatch, "--needed-of", "4"])).toEqual(answerOf(2, 2));
  });

  it("leaves out the lines that the proof of the sweep covers, and says how many they are", () => {
    const { patch, asPatch } = makeChange(sampleOfNames(2));
    writeFileSync(
      patch,
      `--- a/${CODE}
+++ b/${CODE}
@@ -1,2 +1,2 @@
-export const NAME0 = "name0"; // the first name
-export const NAME1 = "another name";
+export const NAME0 = "name0";
+export const NAME1 = "name1";
`,
    );
    const { printed, ...ended } = answerOf(1, 2);

    expect(runMutationTool([...asPatch, "--needed-of", "4"])).toEqual({
      ...ended,
      printed: `Mutation: changed lines left out, since the proof of the sweep covers them: 1.\n${printed}`,
    });
  });
});

describe("the mutation tool asked for the needed shards of a change with kept verdicts", () => {
  function makeChangeWithKeptVerdicts(offered: number, kept: number) {
    const sample = sampleOfNames(offered);
    const files = { ...sample.files, "pnpm-lock.yaml": LOCK_THAT_NAMES_VITEST };
    const { inside, root, asPatch } = makeChange({ ...sample, files });
    const folder = join(inside, "parts");
    keepAsNoticed(root, folder, listWrongChangesOfPatch(root, patchOf(sample)).slice(0, kept), TEST);
    return { root, asked: [...asPatch, "--needed-of", "16", "--prepared", folder] };
  }

  it.each([
    [161, 2, 160, 2],
    [162, 2, 161, 3],
    [180, 20, 161, 3],
    [180, 21, 161, 3],
    [161, 161, 9, 2],
  ])(
    "offers %i, and with %i kept counts the shards for the %i that are left, one in twenty of the kept among them: %i, in a project where nothing is installed",
    (offered, kept, left, needed) => {
      const { root, asked } = makeChangeWithKeptVerdicts(offered, kept);
      expect(existsSync(join(root, "node_modules"))).toBe(false);
      expect(runMutationTool(asked)).toEqual({
        status: 0,
        printed: `Wrong changes that the change offers: ${offered}\nWrong changes that are left to try: ${left}\nShards that the change needs: ${needed}\n`,
        usage: "",
      });
    },
  );

  it("answers as without them when none is kept, the only one is tried anyway, or the project turned them off", () => {
    expect(runMutationTool(makeChangeWithKeptVerdicts(161, 0).asked)).toEqual(answerOf(161, 3));
    expect(runMutationTool(makeChangeWithKeptVerdicts(161, 1).asked)).toEqual(answerOf(161, 3));
    const { root, asked } = makeChangeWithKeptVerdicts(161, 20);
    writeIn(root, "mutation.json", '{ "keptVerdicts": false }');
    expect(runMutationTool(asked)).toEqual(answerOf(161, 3));
  });
});

describe("the mutation tool asked for the needed shards of what it cannot judge", () => {
  it("tells no number for a folder that is no project, and says why", () => {
    const root = join(top, "no-project");
    mkdirSync(root);
    const { patch } = makeChange(sampleOfNames(1));

    expect(runMutationTool(["--root", root, "--patch", patch, "--needed-of", "4"])).toEqual(
      nothingToldFor(
        `${root} has no package.json, so it is not the folder of a project. Start the tool in that folder, or name it with --root.`,
      ),
    );
  });

  it("tells no number for a change to code that it does not read, and says why", () => {
    const { patch, asPatch } = makeChange(sampleOfNames(1));
    writeFileSync(patch, addingAll("src/view.tsx", "export const view = 1;\n"));

    expect(runMutationTool([...asPatch, "--needed-of", "4"])).toEqual(
      nothingToldFor(
        "The change touches code that this tool does not read: src/view.tsx. It reads TypeScript in files that end in .ts, and nobody would try a wrong change to these. First move that code into files that end in .ts, so that its lines are tried. Whether code of the project is judged at all is for its owner to say, and not for a change to.",
      ),
    );
  });

  it("tells no number when no change is named, and says how the tool is used", () => {
    const { status, printed, usage } = runMutationTool(["--needed-of", "4"]);

    expect([status, printed]).toEqual([2, ""]);
    expect(usage).toMatch(/^Usage: pnpm mutation \[--since <commit>\]/);
  });
});

describe("the option --needed-of", () => {
  it.each(["0", "1.5", "four", ""])("tells nothing for '%s', and says what to give", (given) => {
    expect(runMutationTool([`--needed-of=${given}`])).toEqual(
      nothingToldFor(
        `${given} is not a number of shards: give --needed-of <n>, a whole number above zero, as in --needed-of 8.`,
      ),
    );
  });

  it.each([
    ["--shard", ["--shard", "1/4"]],
    ["--prepare", ["--prepare", "1/4"]],
  ])("tells nothing beside %s, and says how to ask", (_, others) => {
    expect(runMutationTool(["--needed-of", "4", ...others])).toEqual(
      nothingToldFor(
        "--needed-of only says how many shards the change needs, so it does not go with --shard or --prepare: give --needed-of <n>, alone or with --prepared <folder>, and then --shard <i>/<needed> or --prepare <i>/<needed> in other calls, with the number that it says.",
      ),
    );
  });

  it("is explained in what the tool says of how it is used", () => {
    const { status, usage } = runMutationTool([]);

    expect(status).toBe(2);
    expect(usage).toContain(
      "[--prepared <folder>]\n                     [--needed-of <n> [--prepared <folder>]]\n",
    );
    expect(usage).toContain(`
--needed-of n tries nothing, prepares nothing and starts no test. It says how many of the n shards
that a pipeline started the change needs: one for each 80 wrong changes, rounded up, at least 2 and at
most n. It counts what the change offers before --most leaves any out. It prints two lines, each with
its number at the end: "Wrong changes that the change offers: " and "Shards that the change needs: ".
With --prepared <folder>, it counts the shards from what the verdicts kept there leave to try, and when
they spare any, a line between the two says how many are left: "Wrong changes that are left to try: ".
The needed shards are then called with --shard i/needed and --prepare i/needed: --needed-of does not
go with --shard or --prepare in one call.
`);
  });
});
