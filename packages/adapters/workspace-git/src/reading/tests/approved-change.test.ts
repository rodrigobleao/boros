import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, createRepository, watchingGit } from "../../testing/index.ts";
import { askInOwnTemporaryFolder } from "../../testing/temporary-folder.ts";

const root = mkdtempSync(join(tmpdir(), "boros-approved-change-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");
const ENOUGH_CHARS = 10_000;
const NAMED_ONLY = { lines: [], hasLinesLeftOut: false, differsBesideLines: true };

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let undo = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, {
    "README.md": "A shop.\n",
    "prices.txt": "10\n12\n",
    "old.txt": "to be replaced\n",
  });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

afterEach(() => {
  undo();
  undo = () => {};
});

async function sealWork(worked: typeof stream, work: (path: string) => void, step = 0, ask = step + 1) {
  const { path } = await workspaces.reopen(project, worked);
  work(path);
  return workspaces.seal(project, worked, { ask, step, attempt: 1, title: `Do the step ${step}` });
}

const writing = (files: Readonly<Record<string, string | Buffer>>) => (path: string) => {
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
};

async function enterTrunk(files: Readonly<Record<string, string>>): Promise<void> {
  const commit = await sealWork(third, writing(files));
  expect(await workspaces.integrate(project, third, commit)).toEqual({ kind: "merged", commit });
}

const compare = (approved: CommitId, present: CommitId, maxChars = ENOUGH_CHARS) =>
  workspaces.compareWithApprovedChange(project, { approved, present, maxChars });

describe("two changes compared as git tells them", () => {
  it("reads lines that look like the headers of a patch as lines", async () => {
    const approved = await sealWork(stream, writing({ "README.md": "" }));
    const text = "++ b/x\n-- a/x\n@@ -1 +1 @@\ndiff --git a/x b/x\nA shop.\n";
    const present = await sealWork(other, writing({ "README.md": text }));

    expect(await compare(approved, present)).toMatchObject({
      files: [
        {
          path: "README.md",
          lines: [
            { side: "approved", change: "removed", text: "A shop." },
            { side: "present", change: "added", text: "++ b/x" },
            { side: "present", change: "added", text: "-- a/x" },
            { side: "present", change: "added", text: "@@ -1 +1 @@" },
            { side: "present", change: "added", text: "diff --git a/x b/x" },
          ],
          differsBesideLines: false,
        },
      ],
    });
  });

  it("writes paths and lines in any alphabet as they are", async () => {
    const path = 'façade "\n書.txt';
    const approved = await sealWork(stream, writing({ [path]: "résumé\n" }));
    const present = await sealWork(other, writing({ [path]: "書\n" }));

    expect(await compare(approved, present)).toMatchObject({
      files: [{ path, lines: [{ text: "résumé" }, { text: "書" }], differsBesideLines: false }],
    });
  });

  it("names a file of bytes that are no text when they differ, also by a byte that no text could tell apart", async () => {
    const same = Buffer.from([0x80, 0x0a]);
    const files = (byte: number) => ({
      "nul.bin": `\0diff --git ${byte}\n`,
      "part.bin": Buffer.concat([Buffer.from("plain\n"), Buffer.from([byte, 0x0a])]),
      "same.bin": same,
      "x.bin": Buffer.from([byte, 0x0a]),
    });
    const approved = await sealWork(stream, writing({ ...files(0xfe), "z.txt": "one\n" }));
    const present = await sealWork(other, writing({ ...files(0xff), "z.txt": "two\n" }));

    expect(await compare(approved, present)).toMatchObject({
      files: [
        { path: "nul.bin", ...NAMED_ONLY },
        { path: "part.bin", ...NAMED_ONLY },
        { path: "x.bin", ...NAMED_ONLY },
        { path: "z.txt", lines: [{ text: "one" }, { text: "two" }], differsBesideLines: false },
      ],
    });
  });

  it.each<[string, (path: string) => void, string]>([
    ["is deleted and not only emptied", (path) => rmSync(join(path, "README.md")), "README.md"],
    ["may be run as a program", (path) => chmodSync(join(path, "README.md"), 0o755), "README.md"],
    [
      "is new and may be run as a program",
      (path) => writeFileSync(join(path, "run.sh"), "run\n", { mode: 0o755 }),
      "run.sh",
    ],
    ["has no end of its last line", (path) => writeFileSync(join(path, "run.sh"), "run"), "run.sh"],
    [
      "is another one moved",
      (path) => renameSync(join(path, "prices.txt"), join(path, "new.txt")),
      "new.txt",
    ],
  ])(
    "names a file that %s, when the approved change has the same lines without that",
    async (_, work, path) => {
      const lines = path === "README.md" && _.startsWith("is deleted") ? { "README.md": "" } : {};
      const alike = path === "run.sh" ? { "run.sh": "run\n" } : lines;
      const approved = await sealWork(stream, writing({ "z.txt": "z\n", ...alike }));
      const present = await sealWork(other, (into) => {
        writing({ "z.txt": "z\n" })(into);
        work(into);
      });

      expect(await compare(approved, present)).toEqual({
        kind: "different",
        files: [{ path, ...NAMED_ONLY }],
        isCut: false,
      });
      expect(await compare(present, present)).toEqual({ kind: "same" });
    },
  );

  it("does not name a new file for being an ordinary one when the trunk brought a file of that name meanwhile", async () => {
    const approved = await sealWork(stream, writing({ "notes.txt": "mine\n" }));
    await enterTrunk({ "notes.txt": "of the trunk\n" });
    const present = await sealWork(other, writing({ "notes.txt": "of the trunk\nmine\n" }));

    expect(await compare(approved, present)).toEqual({ kind: "same" });
  });

  it("does not name a file for a mode that the trunk gave it and neither change touched", async () => {
    const withNote = writing({ "README.md": "A shop.\nmine\n" });
    const approved = await sealWork(stream, withNote);
    const madeProgram = await sealWork(third, (path) => chmodSync(join(path, "README.md"), 0o755));
    await workspaces.integrate(project, third, madeProgram);
    const present = await sealWork(other, withNote);

    expect(await compare(approved, present)).toEqual({ kind: "same" });
  });

  it("names a file that was moved to the same place from another one", async () => {
    const movedFrom = (path: string) => (into: string) => renameSync(join(into, path), join(into, "new.txt"));
    const approved = await sealWork(stream, movedFrom("prices.txt"));
    const present = await sealWork(other, movedFrom("old.txt"));

    expect(await compare(approved, present)).toEqual({
      kind: "different",
      files: [{ path: "new.txt", ...NAMED_ONLY }],
      isCut: false,
    });
  });

  it("names a file that became a link when only the end of the last line of the link differs", async () => {
    const linkedTo = (target: string) => (path: string) => {
      rmSync(join(path, "old.txt"));
      symlinkSync(target, join(path, "old.txt"));
    };
    const approved = await sealWork(stream, linkedTo("README.md"));
    const present = await sealWork(other, linkedTo("README.md\n"));

    expect(await compare(approved, present)).toEqual({
      kind: "different",
      files: [{ path: "old.txt", ...NAMED_ONLY }],
      isCut: false,
    });
  });

  it("reads a file that became a link as the lines of both, and the files after it as theirs", async () => {
    const linked = (path: string) => {
      rmSync(join(path, "old.txt"));
      symlinkSync("README.md", join(path, "old.txt"));
    };
    const approved = await sealWork(stream, writing({ "z.txt": "one\n" }));
    const present = await sealWork(other, (path) => {
      linked(path);
      writing({ "z.txt": "two\n" })(path);
    });

    expect(await compare(approved, present)).toMatchObject({
      files: [
        {
          path: "old.txt",
          lines: [
            { change: "removed", text: "to be replaced" },
            { change: "added", text: "README.md" },
          ],
          differsBesideLines: true,
        },
        { path: "z.txt", lines: [{ text: "one" }, { text: "two" }] },
      ],
    });
  });

  it("goes through two files in a folder made for them alone, in the temporary folder of the machine", async () => {
    const commit = await sealWork(stream, writing({ "notes.txt": "a note\n" }));
    const record = join(folder, "asked.txt");
    undo = watchingGit(join(folder, "watching"), {
      before: `for each in "$@"; do case "$each" in --output=*) echo "$each" >> '${record}' ;; esac; done`,
    });
    await askInOwnTemporaryFolder(folder, () => compare(commit, commit));

    const written = readFileSync(record, "utf8").trim().split("\n");
    const place = /^--output=.*\/temporary-\w{6}\/(boros-compared-)\w{6}\/(.*)$/;
    expect(written.map((argument) => place.exec(argument)?.slice(1))).toEqual([
      ["boros-compared-", "approved.patch"],
      ["boros-compared-", "present.patch"],
    ]);
  });

  it("does not fail for more than git may print, and answers no more than it was asked for", async () => {
    const manyLines = (word: string) => `${word.repeat(20)}\n`.repeat(100_000);
    const approved = await sealWork(stream, writing({ "many.txt": manyLines("approved") }));
    const present = await sealWork(other, writing({ "many.txt": manyLines("present") }));

    const answer = await compare(approved, present, 100);
    expect(answer).toMatchObject({ isCut: true, files: [{ path: "many.txt", hasLinesLeftOut: true }] });
    expect(JSON.stringify(answer).length).toBeLessThan(1_000);
  });
});

describe("a comparison that git could not make", () => {
  const unknown = CommitIdSchema.parse("f".repeat(40));

  it("answers nothing for an approved commit that is not there, and fails when git ends as if it were not and says why, or ends otherwise", async () => {
    const present = await sealWork(stream, writing({ "notes.txt": "a note\n" }));
    expect(await compare(unknown, present)).toBeUndefined();

    for (const ending of ["echo broken >&2; exit 1", "exit 128", "kill -9 $$"]) {
      undo = watchingGit(join(folder, "watching"), {
        before: `case "$*" in *cat-file*) ${ending} ;; esac`,
      });
      await expect(compare(unknown, present)).rejects.toThrow(
        /^git cat-file -e f{40} failed in .*project\.git: (?:broken)?$/,
      );
      undo();
    }
  });

  it("fails with what git said when the trunk is not there, and leaves no file behind", async () => {
    const commit = await sealWork(stream, writing({ "notes.txt": "a note\n" }));
    const lost = ProjectConfigSchema.parse({ ...project, trunk: "no-such-trunk" });
    const { answer, left } = await askInOwnTemporaryFolder(folder, () =>
      workspaces.compareWithApprovedChange(lost, { approved: commit, present: commit, maxChars: 1 }),
    );

    expect(String(answer)).toMatch(
      /^Error: git merge-base [0-9a-f]{40} refs\/heads\/no-such-trunk failed in /,
    );
    expect(left).toEqual([]);
  });

  it("compares with the trunk itself, and not with a tag of its name", async () => {
    const approved = await sealWork(stream, writing({ "notes.txt": "a note\n" }));
    await gitOutput(project.repository, ["tag", "main", approved]);
    const trunk = CommitIdSchema.parse(await commitAt(project.repository, "refs/heads/main"));

    expect(await compare(approved, trunk)).toMatchObject({ files: [{ path: "notes.txt" }] });
  });
});
