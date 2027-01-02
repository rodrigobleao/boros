import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_SUBJECTS_OF_JOINED_FILE } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it, vi } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import {
  type Change,
  type ClashingWork,
  changeFolder,
  makeClashingWork,
} from "../../testing/clashing-work.ts";
import {
  commitOnTrunk,
  joinWorkOn,
  plainSubjects,
  readJoinedPlacesByNextBoros,
  seedOfWork,
} from "../../testing/joined-work.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-subjects-of-file-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CLASH = [{ "list.txt": "a\n" }, { "list.txt": "a\nt\n" }, { "list.txt": "a\ns\n" }] as const;

let cases = 0;

function clashOf(start: Change, onTrunk: Change, ...ofStream: readonly Change[]): Promise<ClashingWork> {
  return makeClashingWork(join(root, `case-${++cases}`), start, onTrunk, ...ofStream);
}

describe("the subjects of the commits of the trunk that changed a joined file", () => {
  it("are the newest ones up to the limit, with how many there were", async () => {
    const sides = await clashOf(...CLASH);
    const expected = ["Change the trunk"];
    const addCommit = (subject: string) => {
      expected.unshift(subject);
      return commitOnTrunk(sides, { "list.txt": `a\nt\n${subject}\n` }, subject);
    };
    let trunk = sides.trunk;
    while (expected.length < MAX_SUBJECTS_OF_JOINED_FILE) trunk = await addCommit(`Edit ${expected.length}`);
    const readFiles = async () =>
      (await readJoinedPlacesByNextBoros(sides, (await joinWorkOn(sides, trunk)).joining)).files;

    expect(await readFiles()).toEqual([
      {
        path: "list.txt",
        commitsOfTrunk: MAX_SUBJECTS_OF_JOINED_FILE,
        newestSubjects: plainSubjects(...expected),
      },
    ]);
    trunk = await addCommit("One more");
    expect(await readFiles()).toEqual([
      {
        path: "list.txt",
        commitsOfTrunk: MAX_SUBJECTS_OF_JOINED_FILE + 1,
        newestSubjects: plainSubjects(...expected.slice(0, MAX_SUBJECTS_OF_JOINED_FILE)),
      },
    ]);
  });

  it("are of the file alone, also when the index holds a name that git would take for the file in place of its path", async () => {
    const sides = await clashOf(...CLASH);
    await commitOnTrunk(sides, { "other.txt": "1\n" }, "Change another file");
    const trunk = await commitOnTrunk(sides, { "(literal)list.txt": "2\n" }, "Add a file with an odd name");
    const { joining } = await joinWorkOn(sides, trunk);

    expect((await readJoinedPlacesByNextBoros(sides, joining)).files).toEqual([
      { path: "list.txt", commitsOfTrunk: 1, newestSubjects: plainSubjects("Change the trunk") },
    ]);
  });

  it("are written as they are in any alphabet, empty when there is none, and said to be unreadable when they are no text", async () => {
    const sides = await clashOf(...CLASH);
    const seed = seedOfWork(sides);
    await commitOnTrunk(sides, { "list.txt": "a\nt\nu\n" }, 'Rename the "façade" 書\u{1B}\n\nAnd why.');
    const commitBytes = async (text: string, message: Buffer) => {
      await changeFolder(seed, { "list.txt": text });
      await gitOutput(seed, ["add", "--all"]);
      const [tree, parent] = [
        await gitOutput(seed, ["write-tree"]),
        await gitOutput(seed, ["rev-parse", "HEAD"]),
      ];
      const by = "Someone <someone@example.com> 1772359200 +0000";
      const headers = `tree ${tree}\nparent ${parent}\nauthor ${by}\ncommitter ${by}\n\n`;
      const made = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
        cwd: seed,
        input: Buffer.concat([Buffer.from(headers), message]),
        encoding: "utf8",
      }).trim();
      await gitOutput(seed, ["reset", "--hard", "--quiet", made]);
      return CommitIdSchema.parse(made);
    };
    await commitBytes("a\nt\nv\n", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    const trunk = await commitBytes("a\nt\nw\n", Buffer.alloc(0));
    const { joining } = await joinWorkOn(sides, trunk);

    expect((await readJoinedPlacesByNextBoros(sides, joining)).files).toEqual([
      {
        path: "list.txt",
        commitsOfTrunk: 4,
        newestSubjects: [
          ...plainSubjects(""),
          { kind: "unreadable" },
          ...plainSubjects('Rename the "façade" 書\u{1B}', "Change the trunk"),
        ],
      },
    ]);
  });

  it("are those of the commits behind each merge, and of a merge only when both its sides changed the file", async () => {
    const sides = await clashOf({ ...CLASH[0], "other.txt": "1\n" }, CLASH[1], CLASH[2]);
    const seed = seedOfWork(sides);
    const mergeBranch = async (from: CommitId, change: Change, subject: string) => {
      await gitOutput(seed, ["checkout", "--quiet", "-B", "topic", from]);
      await commitOnTrunk(sides, change, subject);
      await gitOutput(seed, ["checkout", "--quiet", "main"]);
      const merged = ["merge", "--quiet", "--no-ff", "--message", `Merge: ${subject}`, "topic"];
      await gitOutput(seed, merged);
      return CommitIdSchema.parse(await gitOutput(seed, ["rev-parse", "HEAD"]));
    };
    await mergeBranch(sides.base, { "other.txt": "2\n" }, "Change another file");
    await mergeBranch(sides.base, CLASH[1], "Make the same change beside it");
    const before = await commitOnTrunk(sides, { "list.txt": "a\nt\nu\nv\nw\n" }, "Add lines");
    await commitOnTrunk(sides, { "list.txt": "a\nt\nu\nv\nW\n" }, "Change the last");
    const trunk = await mergeBranch(before, { "list.txt": "a\nt\nU\nv\nw\n" }, "Change the third");
    const { joining } = await joinWorkOn(sides, trunk);

    const { files } = await readJoinedPlacesByNextBoros(sides, joining);
    const subjects = files.flatMap(({ newestSubjects }) => newestSubjects);
    expect(files).toMatchObject([{ path: "list.txt", commitsOfTrunk: 7 }]);
    expect(subjects.slice(0, 1)).toEqual(plainSubjects("Merge: Change the third"));
    expect(new Set(subjects.slice(1, 3))).toEqual(
      new Set(plainSubjects("Change the last", "Change the third")),
    );
    expect(subjects.slice(3, 4)).toEqual(plainSubjects("Add lines"));
    expect(new Set(subjects.slice(4))).toEqual(
      new Set(
        plainSubjects(
          "Merge: Make the same change beside it",
          "Make the same change beside it",
          "Change the trunk",
        ),
      ),
    );
  });
});
