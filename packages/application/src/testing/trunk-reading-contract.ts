import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeComparingWithTrunk } from "./comparison-with-trunk-contract.ts";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const ID_OF_NO_COMMIT = CommitIdSchema.parse("d".repeat(40));

const BLANK_ENDS = "\n \t10\n\n  20 \n\n";

export function describeReadingTheTrunk(name: string, make: MakeWorkspaces): void {
  describeComparingWithTrunk(name, make);
  describeFilesOfTrunk(name, make);
  describeMovesOnTrunk(name, make);
  describe(`${name}, reading the trunk without a workspace`, () => {
    it("answers the commit of the trunk", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      expect(start).toBe(await under.trunk());

      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const moved = await workspaces.trunkHead(project);
      expect(moved).not.toBe(start);
      expect(moved).toBe(await under.trunk());
      expect(await workspaces.trunkHead(project)).toBe(moved);
    });

    it("answers a file as the trunk has it, whatever a workspace holds", async () => {
      const under = await make({ ...STARTING_FILES, "blank.txt": BLANK_ENDS, "docs/maps.txt": "a map\n" });
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "README.md", "A shop of books.\n");
      expect(await workspaces.trunkFile(project, "README.md")).toBe("A shop.\n");
      await sealed(under, first, { "README.md": "A shop of books.\n", "model.txt": "a book\n" });

      expect(await workspaces.trunkFile(project, "README.md")).toBe("A shop.\n");
      expect(await workspaces.trunkFile(project, "README.md")).toBe("A shop.\n");
      expect(await workspaces.trunkFile(project, "blank.txt")).toBe(BLANK_ENDS);
      expect(await workspaces.trunkFile(project, "docs/maps.txt")).toBe("a map\n");
      expect(await workspaces.trunkFile(project, "docs")).toBeUndefined();
      expect(await workspaces.trunkFile(project, "model.txt")).toBeUndefined();
      expect(await workspaces.trunkFile(project, "model.txt")).toBeUndefined();

      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const moved = await workspaces.trunkHead(project);
      expect(await workspaces.trunkFile(project, "README.md")).toBe("A shop, with maps.\n");
      expect(await workspaces.trunkFile(project, "README.md", moved)).toBe("A shop, with maps.\n");
      expect(await workspaces.trunkFile(project, "README.md", start)).toBe("A shop.\n");
      expect(await workspaces.trunkFile(project, "README.md", start)).toBe("A shop.\n");
      expect(await under.read(path, "README.md")).toBe("A shop of books.\n");
    });

    it("finds a commit that is on the trunk by its whole id, and no other", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const moved = await workspaces.trunkHead(project);
      const outside = await sealed(under, first, { "model.txt": "a book\n" });

      expect(await workspaces.findCommitOnTrunk(project, start, moved)).toBe(start);
      expect(await workspaces.findCommitOnTrunk(project, moved, moved)).toBe(moved);
      expect(await workspaces.findCommitOnTrunk(project, moved, start)).toBeUndefined();
      expect(await workspaces.findCommitOnTrunk(project, outside, moved)).toBeUndefined();
      expect(await workspaces.findCommitOnTrunk(project, ID_OF_NO_COMMIT, moved)).toBeUndefined();
      for (const named of ["", "HEAD", project.trunk, "--all", `${moved}^`, ` ${moved}`, moved.slice(0, 6)]) {
        expect(await workspaces.findCommitOnTrunk(project, named, moved)).toBeUndefined();
      }
    });

    it("lists the files that the trunk changed since a commit, and nothing for a commit that it never held", async () => {
      const under = await make({ ...STARTING_FILES, "maps.txt": "a map\n" });
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      expect(await workspaces.listPathsChangedOnTrunk(project, start, start)).toEqual([]);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await under.moveTrunk("new.txt", "a page\n");
      const moved = await workspaces.trunkHead(project);
      const outside = await sealed(under, first, { "model.txt": "a book\n" });

      const changed = ["README.md", "new.txt"];
      expect(await workspaces.listPathsChangedOnTrunk(project, start, moved)).toEqual(changed);
      expect(await workspaces.listPathsChangedOnTrunk(project, moved, start)).toBeUndefined();
      expect(await workspaces.listPathsChangedOnTrunk(project, outside, moved)).toBeUndefined();
      expect(await workspaces.listPathsChangedOnTrunk(project, ID_OF_NO_COMMIT, moved)).toBeUndefined();
    });

    it("lists the files of each of the last changes of the trunk, the newest first, as many as are asked", async () => {
      const under = await make({ ...STARTING_FILES, "maps.txt": "a map\n" });
      const { workspaces, project } = under;
      await under.moveTrunk("a page.txt", "a page\n");
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await under.moveTrunk("README.md", "A shop, with old maps.\n");
      await sealed(under, first, { "model.txt": "a book\n" });

      const lastThree = [["README.md"], ["README.md"], ["a page.txt"]];
      expect(await workspaces.listPathsOfLastChangesOnTrunk(project, 3)).toEqual(lastThree);
      expect(await workspaces.listPathsOfLastChangesOnTrunk(project, 3)).toEqual(lastThree);
      expect(await workspaces.listPathsOfLastChangesOnTrunk(project, 1)).toEqual([["README.md"]]);
      const all = await workspaces.listPathsOfLastChangesOnTrunk(project, 500);
      expect(all.slice(0, 3)).toEqual(lastThree);
      expect(all.flat()).toContain("maps.txt");
    });
  });
}

type WhereFilesGo = Readonly<Record<string, string | undefined>>;

async function moveFilesInFolder(under: WorkspacesUnderTest, folder: string, going: WhereFilesGo) {
  for (const [from, to] of Object.entries(going)) {
    const content = await under.read(folder, from);
    if (content === undefined) throw new Error(`The trunk holds no file ${from} to move.`);
    await under.remove(folder, from);
    if (to !== undefined) await under.write(folder, to, content);
  }
}

async function enterTrunkMovingFiles(
  under: WorkspacesUnderTest,
  ...steps: readonly WhereFilesGo[]
): Promise<CommitId[]> {
  const { workspaces, project } = under;
  const { path } = await workspaces.reopen(project, first);
  let entered = await workspaces.trunkHead(project);
  const commits: CommitId[] = [];
  for (const [index, going] of steps.entries()) {
    await moveFilesInFolder(under, path, going);
    entered = await workspaces.seal(project, first, labelOf(index + 1));
    commits.push(entered);
  }
  expect(await workspaces.integrate(project, first, entered)).toEqual({ kind: "merged", commit: entered });
  return commits;
}

function describeFilesOfTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked which files the trunk holds`, () => {
    it("lists every file of the trunk as it is now, or of the commit that is named, and says which commit it read", async () => {
      const under = await make({ ...STARTING_FILES, "docs/old/maps.txt": "a map\n" });
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      const atStart = { commit: start, paths: ["README.md", "docs/old/maps.txt", "prices.txt"] };
      expect(await workspaces.listFilesOfTrunk(project)).toEqual(atStart);

      await enterTrunkMovingFiles(under, { "docs/old/maps.txt": "maps.txt", "prices.txt": undefined });
      const now = { commit: await under.trunk(), paths: ["README.md", "maps.txt"] };
      expect(await workspaces.listFilesOfTrunk(project)).toEqual(now);
      expect(await workspaces.listFilesOfTrunk(project)).toEqual(now);
      expect(await workspaces.listFilesOfTrunk(project, start)).toEqual(atStart);
      expect(await workspaces.listFilesOfTrunk(project, start)).toEqual(atStart);
      expect(await under.trunk()).toBe(now.commit);
    });

    it("fails for a commit that the repository does not hold, and lists nothing", async () => {
      const { workspaces, project } = await make(STARTING_FILES);
      await expect(workspaces.listFilesOfTrunk(project, ID_OF_NO_COMMIT)).rejects.toThrow(ID_OF_NO_COMMIT);
      await expect(workspaces.listMovesOldestFirst(project, ID_OF_NO_COMMIT)).rejects.toThrow(
        ID_OF_NO_COMMIT,
      );
    });
  });
}

function describeMovesOnTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked where the files of the trunk moved`, () => {
    it("says a move from the commit that made it on, the same when asked twice", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      const [moved = start] = await enterTrunkMovingFiles(under, { "prices.txt": "shop/prices.txt" });

      const moves = [{ from: "prices.txt", to: "shop/prices.txt" }];
      expect(await workspaces.listMovesOldestFirst(project, moved)).toEqual(moves);
      expect(await workspaces.listMovesOldestFirst(project, moved)).toEqual(moves);
      expect(await workspaces.listMovesOldestFirst(project, start)).toEqual([]);
    });

    it("says each move of a file that moved twice, the oldest first", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      const [once = start, twice = start] = await enterTrunkMovingFiles(
        under,
        { "prices.txt": "shop/prices.txt" },
        { "shop/prices.txt": "a/costs.txt" },
      );

      const oldest = { from: "prices.txt", to: "shop/prices.txt" };
      const newest = { from: "shop/prices.txt", to: "a/costs.txt" };
      expect(await workspaces.listMovesOldestFirst(project, twice)).toEqual([oldest, newest]);
      expect(await workspaces.listMovesOldestFirst(project, once)).toEqual([oldest]);
    });

    it("still says the move of a file that was removed after it, and no move of one that was only removed", async () => {
      const under = await make({ ...STARTING_FILES, "maps.txt": "a map\n" });
      const { workspaces, project } = under;
      const removed = { "docs/maps.txt": undefined, "prices.txt": undefined };
      await enterTrunkMovingFiles(under, { "maps.txt": "docs/maps.txt" }, removed);

      const { commit, paths } = await workspaces.listFilesOfTrunk(project);
      expect(paths).toEqual(["README.md"]);
      const moves = [{ from: "maps.txt", to: "docs/maps.txt" }];
      expect(await workspaces.listMovesOldestFirst(project, commit)).toEqual(moves);
    });

    it("says the move of each file of a folder that moved whole, to the file of its name when two say the same", async () => {
      const files = { "old/a/one.txt": "same\n", "old/b/two.txt": "same\n", "old/three.txt": "other\n" };
      const under = await make({ ...STARTING_FILES, ...files });
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      const [moved = start] = await enterTrunkMovingFiles(under, {
        "old/a/one.txt": "new/z/one.txt",
        "old/b/two.txt": "new/c/two.txt",
        "old/three.txt": "new/three.txt",
      });

      expect(await workspaces.listMovesOldestFirst(project, moved)).toEqual([
        { from: "old/b/two.txt", to: "new/c/two.txt" },
        { from: "old/three.txt", to: "new/three.txt" },
        { from: "old/a/one.txt", to: "new/z/one.txt" },
      ]);
    });
  });
}
