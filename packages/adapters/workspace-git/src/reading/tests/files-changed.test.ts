import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { CommitIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, createRepository, watchingGit } from "../../testing/index.ts";
import { askInOwnTemporaryFolder } from "../../testing/temporary-folder.ts";

type EntryOfTree = Readonly<{
  path: string | Buffer;
  content: string | Buffer;
  mode?: "100755" | "120000" | "160000";
}>;

const root = mkdtempSync(join(tmpdir(), "boros-files-changed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let cases = 0;
let repository: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

function writeObject(command: readonly string[], input: string | Buffer): string {
  return execFileSync("git", [...command], { cwd: repository, input, encoding: "utf8" }).trim();
}

async function commitOf(entries: readonly EntryOfTree[]) {
  const rows = entries.map(({ path, content, mode = "100644" }) => {
    const isRepository = mode === "160000";
    const object = isRepository ? `${content}` : writeObject(["hash-object", "-w", "--stdin"], content);
    const start = `${mode} ${isRepository ? "commit" : "blob"} ${object}\t`;
    return Buffer.concat([Buffer.from(start), Buffer.from(path), Buffer.from("\0")]);
  });
  const tree = writeObject(["mktree", "-z", "--missing"], Buffer.concat(rows));
  return CommitIdSchema.parse(await gitOutput(repository, ["commit-tree", tree, "-m", "Files"]));
}

async function compareTrees(before: readonly EntryOfTree[], after: readonly EntryOfTree[]) {
  const commits = { since: await commitOf(before), candidate: await commitOf(after) };
  return workspaces.filesChangedSince(project, commits);
}

describe("the files that changed between two commits, as git tells them", () => {
  it("reads lines that look like the headers of a patch as lines", async () => {
    const lines = ["++ b/x", "-- a/x", "@@ -1 +1 @@", "diff --git a/x b/x", "Binary files a and b differ"];
    const content = `${lines.join("\n")}\n`;

    expect(await compareTrees([], [{ path: "a.txt", content }])).toMatchObject([
      { change: "new", content: { kind: "text", hunks: [{ removed: [], added: lines }] } },
    ]);
    expect(await compareTrees([{ path: "a.txt", content }], [])).toMatchObject([
      { change: "gone", content: { kind: "text", hunks: [{ removed: lines, added: [] }] } },
    ]);
  });

  it("writes paths and lines in any alphabet as they are", async () => {
    const path = 'façade "\n書.txt';
    expect(await compareTrees([], [{ path, content: "résumé 書\n" }])).toEqual([
      {
        file: { kind: "named", path },
        change: "new",
        hasOtherModeOrKind: false,
        content: { kind: "text", hunks: [{ removed: [], added: ["résumé 書"] }] },
      },
    ]);
  });

  it("says that a name is unreadable when its bytes are no text, and leaves neither it nor the file after it out", async () => {
    const path = Buffer.from([0x61, 0xff]);
    expect(
      await compareTrees(
        [],
        [
          { path, content: "one\n" },
          { path: "b.txt", content: "two\n" },
        ],
      ),
    ).toMatchObject([
      { file: { kind: "unreadable" }, change: "new", content: { hunks: [{ added: ["one"] }] } },
      { file: { kind: "named", path: "b.txt" }, change: "new", content: { hunks: [{ added: ["two"] }] } },
    ]);
  });

  it("says that a file is binary when a line taken away or added is no text, though git shows it as lines", async () => {
    const noText = Buffer.from([0xff, 0x0a]);
    const before = [
      { path: "a.txt", content: noText },
      { path: "b.txt", content: "plain\n" },
      { path: "c.txt", content: "plain\n" },
    ];
    const after = [
      { path: "a.txt", content: "plain\n" },
      { path: "b.txt", content: noText },
      { path: "c.txt", content: "other\n" },
    ];
    expect((await compareTrees(before, after)).map(({ content }) => content.kind)).toEqual([
      "binary",
      "binary",
      "text",
    ]);
  });

  it("tells a file that became a link with the lines of both, and the file after it with its own", async () => {
    const before = [
      { path: "a.txt", content: "a\n" },
      { path: "b.txt", content: "b\n" },
    ];
    const after = [
      { path: "a.txt", content: "b.txt", mode: "120000" },
      { path: "b.txt", content: "b\nc\n" },
    ] as const;
    expect(await compareTrees(before, after)).toEqual([
      {
        file: { kind: "named", path: "a.txt" },
        change: "changed",
        hasOtherModeOrKind: true,
        content: {
          kind: "text",
          hunks: [
            { removed: ["a"], added: [] },
            { removed: [], added: ["b.txt"] },
          ],
        },
      },
      {
        file: { kind: "named", path: "b.txt" },
        change: "changed",
        hasOtherModeOrKind: false,
        content: { kind: "text", hunks: [{ removed: [], added: ["c"] }] },
      },
    ]);
  });

  it("says that a file is binary when only one of what it was and the link it became is", async () => {
    const before = [{ path: "a.bin", content: "\0\n" }];
    const after = [{ path: "a.bin", content: "b.txt", mode: "120000" }] as const;
    const binary = { change: "changed", hasOtherModeOrKind: true, content: { kind: "binary" } };
    expect(await compareTrees(before, after)).toMatchObject([binary]);
    expect(await compareTrees(after, before)).toMatchObject([binary]);
  });

  it("tells lines changed beside each other in hunks of their own, and is binary when one of them is no text", async () => {
    const before = [{ path: "a.txt", content: "a\nb\nc\n" }];
    const after = [{ path: "a.txt", content: "A\nb\nC\n" }];
    const hunks = [
      { removed: ["a"], added: ["A"] },
      { removed: ["c"], added: ["C"] },
    ];
    expect(await compareTrees(before, after)).toMatchObject([{ content: { kind: "text", hunks } }]);
    const noText = Buffer.concat([Buffer.from("A\nb\n"), Buffer.from([0xff, 0x0a])]);
    expect(await compareTrees(before, [{ path: "a.txt", content: noText }])).toMatchObject([
      { content: { kind: "binary" } },
    ]);
  });

  it("says that a file is binary for a byte that no changed line holds", async () => {
    const before = [{ path: "a.bin", content: "\0\nplain\n" }];
    const after = [{ path: "a.bin", content: "\0\nplain\nmore\n" }];
    expect(await compareTrees(before, after)).toMatchObject([{ content: { kind: "binary" } }]);
  });

  it("tells a file that moved as one gone, of no other mode, and one new", async () => {
    const content = "a\nb\n";
    const kindOf = { hasOtherModeOrKind: false };
    expect(await compareTrees([{ path: "old.txt", content }], [{ path: "new.txt", content }])).toMatchObject([
      { file: { path: "new.txt" }, change: "new", ...kindOf },
      { file: { path: "old.txt" }, change: "gone", ...kindOf },
    ]);
  });

  it("does not leave out a link to another repository, new or moved to another commit", async () => {
    const linkTo = (digit: string) => ({ path: "sub", content: digit.repeat(40), mode: "160000" }) as const;
    expect(await compareTrees([], [linkTo("a")])).toMatchObject([
      { file: { path: "sub" }, change: "new", hasOtherModeOrKind: true },
    ]);
    expect(await compareTrees([linkTo("a")], [linkTo("b")])).toMatchObject([
      { file: { path: "sub" }, change: "changed", content: { hunks: [{ removed: [expect.any(String)] }] } },
    ]);
  });

  it("does not take a program that stays one for a file of another mode", async () => {
    const program = (content: string) => ({ path: "run.sh", content, mode: "100755" }) as const;
    expect(await compareTrees([program("a\n")], [program("a\nb\n")])).toMatchObject([
      { change: "changed", hasOtherModeOrKind: false },
    ]);
  });

  it("writes the patch in a folder of its own, and leaves nothing behind, also when it fails", async () => {
    const known = CommitIdSchema.parse(await commitAt(repository, "main"));
    const unknown = CommitIdSchema.parse("f".repeat(40));
    const record = join(root, `asked-${cases}.txt`);
    const undo = watchingGit(join(root, `watching-${cases}`), {
      before: `for each in "$@"; do case "$each" in --output=*) echo "$each" >> '${record}' ;; esac; done`,
    });
    const ask = (since: typeof known) =>
      askInOwnTemporaryFolder(root, () =>
        workspaces.filesChangedSince(project, { since, candidate: known }),
      ).finally(undo);

    expect(await ask(known)).toEqual({ answer: [], left: [] });
    expect(readFileSync(record, "utf8")).toMatch(
      /^--output=.*\/temporary-\w{6}\/boros-changed-\w{6}\/changed\.patch\n$/,
    );
    const failed = await ask(unknown);
    expect(String(failed.answer)).toContain(unknown);
    expect(failed.left).toEqual([]);
  });
});
