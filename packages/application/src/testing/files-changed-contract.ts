import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

async function takeTwoCandidates(
  under: WorkspacesUnderTest,
  before: Readonly<Record<string, string>>,
  mend: (folder: string) => Promise<void>,
): Promise<{ since: CommitId; candidate: CommitId }> {
  const { workspaces, project } = under;
  const { path } = await workspaces.prepare(project, first);
  for (const [file, content] of Object.entries(before)) await under.write(path, file, content);
  const { commit: since } = await workspaces.candidate(project, first, roundOf(1));
  await mend(path);
  const { commit: candidate } = await workspaces.candidate(project, first, roundOf(2));
  return { since, candidate };
}

function plainFile(path: string, change: "new" | "changed" | "gone", removed: string[], added: string[]) {
  return {
    file: { kind: "named", path },
    change,
    hasOtherModeOrKind: false,
    content: { kind: "text", hunks: [{ removed, added }] },
  };
}

export function describeFilesChangedSince(name: string, make: MakeWorkspaces): void {
  describe(`${name}, telling what a candidate changed since a commit of its stream`, () => {
    it("tells each file that is new, changed or gone with its lines, and nothing that the stream did before or the trunk since", async () => {
      const under = await make(STARTING_FILES);
      const commits = await takeTwoCandidates(
        under,
        { "model.txt": "one\ntwo\nthree\nfour\n", "earlier.txt": "of the stream\n" },
        async (path) => {
          await under.write(path, "model.txt", "zero\none\ntwo\n3\nfour\n");
          await under.write(path, "tests/new.txt", "a\n\nb\n");
          await under.remove(path, "prices.txt");
        },
      );
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      expect(await under.workspaces.filesChangedSince(under.project, commits)).toEqual([
        {
          ...plainFile("model.txt", "changed", [], []),
          content: {
            kind: "text",
            hunks: [
              { removed: [], added: ["zero"] },
              { removed: ["three"], added: ["3"] },
            ],
          },
        },
        plainFile("prices.txt", "gone", ["10"], []),
        plainFile("tests/new.txt", "new", [], ["a", "", "b"]),
      ]);
    });

    it("answers the same when asked twice, and changes neither the workspace nor the candidate that is kept", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commits = await takeTwoCandidates(under, {}, async (path) => {
        await under.write(path, "model.txt", "a book\n");
      });
      const { path } = await workspaces.locate(project, first);
      await under.write(path, "loose.txt", "left by a run\n");
      const answered = await workspaces.filesChangedSince(project, commits);

      expect(answered).toEqual([plainFile("model.txt", "new", [], ["a book"])]);
      expect(await workspaces.filesChangedSince(project, commits)).toEqual(answered);
      expect(await under.read(path, "loose.txt")).toBe("left by a run\n");
      expect(await workspaces.keptCandidate(project, first)).toBe(commits.candidate);
    });

    it("answers no file for a candidate that changed nothing", async () => {
      const under = await make(STARTING_FILES);
      const commits = await takeTwoCandidates(under, { "model.txt": "a book\n" }, async () => {});
      expect(await under.workspaces.filesChangedSince(under.project, commits)).toEqual([]);
    });

    it("tells a file that moved as one gone and one new", async () => {
      const under = await make(STARTING_FILES);
      const commits = await takeTwoCandidates(under, { "old.txt": "a\nb\n" }, async (path) => {
        await under.remove(path, "old.txt");
        await under.write(path, "new.txt", "a\nb\n");
      });
      expect(await under.workspaces.filesChangedSince(under.project, commits)).toEqual([
        plainFile("new.txt", "new", [], ["a", "b"]),
        plainFile("old.txt", "gone", ["a", "b"], []),
      ]);
    });

    it("tells a last line that got an end as taken away and added", async () => {
      const under = await make(STARTING_FILES);
      const commits = await takeTwoCandidates(under, { "model.txt": "a" }, async (path) => {
        await under.write(path, "model.txt", "a\n");
      });
      expect(await under.workspaces.filesChangedSince(under.project, commits)).toEqual([
        plainFile("model.txt", "changed", ["a"], ["a"]),
      ]);
    });

    it("tells a new file with nothing in it", async () => {
      const under = await make(STARTING_FILES);
      const commits = await takeTwoCandidates(under, {}, async (path) => {
        await under.write(path, "empty.txt", "");
      });
      expect(await under.workspaces.filesChangedSince(under.project, commits)).toEqual([
        { ...plainFile("empty.txt", "new", [], []), content: { kind: "text", hunks: [] } },
      ]);
    });

    it("says that the mode or the kind of a file changed, and that a new one is no plain file", async () => {
      const under = await make(STARTING_FILES);
      const files = { "a.txt": "a\n", "b.txt": "b\n", "gone.txt": "gone\n" };
      const commits = await takeTwoCandidates(under, files, async (path) => {
        await under.makeProgram(path, "a.txt");
        await under.writeLink(path, "b.txt", "a.txt");
        await under.writeLink(path, "c.txt", "a.txt");
        await under.makeProgram(path, "gone.txt");
        await under.remove(path, "gone.txt");
      });
      expect(await under.workspaces.filesChangedSince(under.project, commits)).toMatchObject([
        {
          file: { path: "a.txt" },
          change: "changed",
          hasOtherModeOrKind: true,
          content: { kind: "text", hunks: [] },
        },
        { file: { path: "b.txt" }, change: "changed", hasOtherModeOrKind: true },
        { file: { path: "c.txt" }, change: "new", hasOtherModeOrKind: true },
        { file: { path: "gone.txt" }, change: "gone", hasOtherModeOrKind: false },
      ]);
    });

    it("says that a file is binary, new, changed or gone, also when the changed line itself is plain", async () => {
      const under = await make(STARTING_FILES);
      const files = { "changed.bin": "\0\nplain\n", "gone.bin": "\0\n" };
      const commits = await takeTwoCandidates(under, files, async (path) => {
        await under.write(path, "changed.bin", "\0\nplain\nmore\n");
        await under.write(path, "new.bin", "\0\n");
        await under.remove(path, "gone.bin");
      });
      const binaryFile = (path: string, change: "new" | "changed" | "gone") => ({
        ...plainFile(path, change, [], []),
        content: { kind: "binary" },
      });
      expect(await under.workspaces.filesChangedSince(under.project, commits)).toEqual([
        binaryFile("changed.bin", "changed"),
        binaryFile("gone.bin", "gone"),
        binaryFile("new.bin", "new"),
      ]);
    });

    it("fails when the repository does not hold one of the two commits", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const known = CommitIdSchema.parse(await under.trunk());
      const unknown = CommitIdSchema.parse("f".repeat(40));
      for (const commits of [
        { since: unknown, candidate: known },
        { since: known, candidate: unknown },
      ])
        await expect(workspaces.filesChangedSince(project, commits)).rejects.toThrow(unknown);
    });
  });
}
