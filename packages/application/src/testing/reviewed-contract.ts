import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { first, labelOf, type MakeWorkspaces, STARTING_FILES, sealed } from "./workspaces-under-test.ts";

export function describeKeepingReviewed(name: string, make: MakeWorkspaces): void {
  describe(`${name}, clearing the workspace of a stream after a review`, () => {
    it("discards what the reviewer left loose, and leaves what the step committed", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await workspaces.locate(project, first);
      await under.write(path, "notes.txt", "left by the reviewer\n");
      await under.write(path, "README.md", "changed by the reviewer\n");
      await workspaces.clearAndKeepReviewed(project, first, commit);

      expect(await under.read(path, "notes.txt")).toBeUndefined();
      expect(await under.read(path, "README.md")).toBe("A shop.\n");
      expect(await under.read(path, "model.txt")).toBe("a book\n");
    });

    it("keeps each commit that a review read, asked twice, after the stream entered the trunk: the rejected one and the fix", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const rejected = await sealed(under, first, { "model.txt": "a book\n" });
      expect(await under.isReviewedKept(rejected)).toBe(false);
      await workspaces.clearAndKeepReviewed(project, first, rejected);
      await workspaces.clearAndKeepReviewed(project, first, rejected);
      expect(await under.isReviewedKept(rejected)).toBe(true);

      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "model.txt", "a better book\n");
      const fix = await workspaces.seal(project, first, { ...labelOf(2), step: 0 });
      expect(await under.isReviewedKept(fix)).toBe(false);
      await workspaces.clearAndKeepReviewed(project, first, fix);
      await workspaces.clearAndKeepReviewed(project, first, fix);

      expect(await workspaces.integrate(project, first, fix)).toEqual({ kind: "merged", commit: fix });
      expect(await under.isReviewedKept(rejected)).toBe(true);
      expect(await under.isReviewedKept(fix)).toBe(true);
    });

    it("refuses a commit that the repository does not hold, and keeps nothing for it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const unknown = CommitIdSchema.parse("f".repeat(40));

      await expect(workspaces.clearAndKeepReviewed(project, first, unknown)).rejects.toThrow(unknown);
      expect(await under.isReviewedKept(unknown)).toBe(false);
    });
  });
}
