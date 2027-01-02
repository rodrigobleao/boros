import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommitId } from "@boros/kernel";
import { afterAll, describe, expect, it, vi } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import { type Change, type ClashingWork, makeClashingWork } from "../../testing/clashing-work.ts";
import { watchingGit } from "../../testing/index.ts";
import {
  commitOnTrunk,
  joinWorkOn,
  plainSubjects,
  readJoinedPlacesByNextBoros,
} from "../../testing/joined-work.ts";
import { askInOwnTemporaryFolder } from "../../testing/temporary-folder.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-joined-places-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LIST = "a\nb\nc\nd\ne\nf\ng\nh\n";
const CLASH = [{ "list.txt": "a\n" }, { "list.txt": "a\nt\n" }, { "list.txt": "a\ns\n" }] as const;
const PLACE_OF_CLASH = {
  path: "list.txt",
  line: 2,
  base: "",
  trunk: "t\n",
  stream: "s\n",
  result: "t\ns\n",
  before: "a\n",
  after: "",
};

let cases = 0;

function clashOf(start: Change, onTrunk: Change, ...ofStream: readonly Change[]): Promise<ClashingWork> {
  return makeClashingWork(join(root, `case-${++cases}`), start, onTrunk, ...ofStream);
}

describe("the joined places of a stream, read again from its commits", () => {
  it("are those of the whole work of a stream of several commits, as they were when it was joined", async () => {
    const sides = await clashOf(
      { "list.txt": LIST, "notes.txt": "n\n" },
      { "list.txt": LIST.replace("b\n", "b\nt\n").replace("g\n", "G\n") },
      { "list.txt": LIST.replace("b\n", "b\ns\n") },
      { "notes.txt": "n\nmore\n" },
      { "list.txt": LIST.replace("b\n", "b\ns\n").replace("h\n", "H\n") },
    );
    const { joining, places } = await joinWorkOn(sides);

    const answered = await readJoinedPlacesByNextBoros(sides, joining);
    expect(answered).toEqual({
      places: [
        {
          path: "list.txt",
          line: 3,
          base: "",
          trunk: "t\n",
          stream: "s\n",
          result: "t\ns\n",
          before: "a\nb\n",
          after: "c\nd\ne\nf\nG\nH\n",
        },
        {
          path: "list.txt",
          line: 9,
          base: "g\nh\n",
          trunk: "G\nh\n",
          stream: "g\nH\n",
          result: "G\nH\n",
          before: "a\nb\nt\ns\nc\nd\ne\nf\n",
          after: "",
        },
      ],
      files: [{ path: "list.txt", commitsOfTrunk: 1, newestSubjects: plainSubjects("Change the trunk") }],
    });
    expect(answered.places).toMatchObject(places);
  });

  it("are the same once the trunk moved on, and name no commit that it took since", async () => {
    const sides = await clashOf(...CLASH);
    const { joining } = await joinWorkOn(sides);
    const answered = await readJoinedPlacesByNextBoros(sides, joining);
    await commitOnTrunk(sides, { "list.txt": "a\nt\nlater\n" }, "Change it later");

    expect(await readJoinedPlacesByNextBoros(sides, joining)).toEqual(answered);
    expect(answered.files).toEqual([
      { path: "list.txt", commitsOfTrunk: 1, newestSubjects: plainSubjects("Change the trunk") },
    ]);
  });

  it("are read also once the project names the file in `generated`", async () => {
    const sides = await clashOf(...CLASH);
    const { joining } = await joinWorkOn(sides);
    expect((await readJoinedPlacesByNextBoros(sides, joining, { generated: ["list.txt"] })).places).toEqual([
      PLACE_OF_CLASH,
    ]);
  });

  it("are told with every letter, space and end of line as the file has it", async () => {
    const start = "\n  \u{FEFF}a\r\n";
    const sides = await clashOf(
      { "list.txt": start },
      { "list.txt": `${start}\u{1B}[31mé\r\n` },
      { "list.txt": `${start}漢\t ` },
    );
    const { joining } = await joinWorkOn(sides);

    expect((await readJoinedPlacesByNextBoros(sides, joining)).places).toEqual([
      {
        path: "list.txt",
        line: 3,
        base: "",
        trunk: "\u{1B}[31mé\r\n",
        stream: "漢\t ",
        result: "\u{1B}[31mé\r\n漢\t ",
        before: start,
        after: "",
      },
    ]);
  });

  it("are told of a file whose name git quotes or would take for a pattern, by its name as it is", async () => {
    const path = '[a]* "façade".txt';
    const sides = await clashOf({ [path]: "a\n" }, { [path]: "a\nt\n" }, { [path]: "a\ns\n" });
    const trunk = await commitOnTrunk(sides, { 'a "façade".txt': "other\n" }, "Change another file");
    const { joining } = await joinWorkOn(sides, trunk);

    expect(await readJoinedPlacesByNextBoros(sides, joining)).toEqual({
      places: [{ ...PLACE_OF_CLASH, path }],
      files: [{ path, commitsOfTrunk: 1, newestSubjects: plainSubjects("Change the trunk") }],
    });
  });

  it("change no ref, are read in a folder of their own, and leave nothing behind, also when they cannot be read", async () => {
    const sides = await clashOf(...CLASH);
    const { joining } = await joinWorkOn(sides);
    await readJoinedPlacesByNextBoros(sides, joining);
    const readRefs = () => gitOutput(sides.repository, ["for-each-ref"]);
    const before = await readRefs();

    const ask = (head: CommitId) =>
      askInOwnTemporaryFolder(root, () => readJoinedPlacesByNextBoros(sides, { ...joining, head }));
    const record = join(root, "asked.txt");
    const unwatch = watchingGit(join(root, "watching"), {
      before: `for each in "$@"; do case "$each" in --output=*) echo "$each" >> '${record}' ;; esac; done`,
    });
    const read = await ask(joining.head).finally(unwatch);
    expect(readFileSync(record, "utf8")).toMatch(
      /^--output=.*\/temporary-\w{6}\/boros-joined-places-\w{6}\/subjects\n$/,
    );
    expect(read).toMatchObject({ answer: { places: [PLACE_OF_CLASH] }, left: [] });
    const refused = await ask(sides.work);
    expect(refused).toEqual({ answer: expect.any(Error), left: [] });
    expect(String(refused.answer)).toContain(`The commit ${sides.work} is not one where places`);
    expect(await readRefs()).toBe(before);
    expect(await gitOutput(sides.checkout.workTree, ["status", "--porcelain"])).toBe("");
  });

  it("fail when the joining left no place in any file, and are not said to be none", async () => {
    const sides = await clashOf(
      { "list.txt": "a\n", "more.txt": "m\n" },
      { "list.txt": "a\nt\n" },
      { "list.txt": "a\ns\n" },
      { "list.txt": "a\n", "more.txt": "M\n" },
    );
    const { joining, places } = await joinWorkOn(sides);
    expect(places).toEqual([]);
    await expect(readJoinedPlacesByNextBoros(sides, joining)).rejects.toThrow(
      `The commit ${joining.head} is not one where places of the work at ${sides.work} were joined with the trunk at ${sides.trunk}.`,
    );
  });
});
