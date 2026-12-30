import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { first, type MakeWorkspaces, STARTING_FILES, sealed } from "./workspaces-under-test.ts";

const ID_OF_NO_COMMIT = CommitIdSchema.parse("d".repeat(40));

const BLANK_ENDS = "\n \t10\n\n  20 \n\n";

export function describeReadingTheTrunk(name: string, make: MakeWorkspaces): void {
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
