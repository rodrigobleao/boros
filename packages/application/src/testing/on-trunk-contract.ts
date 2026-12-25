import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

async function takeCandidateWithFiles(
  under: WorkspacesUnderTest,
  stream: StreamId,
  round: number,
  files: Readonly<Record<string, string>>,
): Promise<CommitId> {
  const { path } = await under.workspaces.reopen(under.project, stream);
  for (const [file, content] of Object.entries(files)) await under.write(path, file, content);
  return (await under.workspaces.candidate(under.project, stream, roundOf(round))).commit;
}

/**
 * What the application is owed when it asks how a candidate would be in the trunk as it is now:
 * the commit that the checks at the remote judge. Part of the contract of the workspaces.
 */
export function describeOnTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting a candidate on the trunk as it is now`, () => {
    it("answers a commit that grew from the trunk and holds the files of the candidate when the trunk did not move", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const trunk = await under.trunk();
      const candidate = await takeCandidateWithFiles(under, first, 1, { "model.txt": "a book\n" });
      const onTrunk = await workspaces.onTrunk(project, first, candidate);

      expect(onTrunk).toMatch(/^[0-9a-f]{40}$/);
      expect(onTrunk).not.toBe(candidate);
      expect(onTrunk).not.toBe(trunk);
      expect(await workspaces.onTrunk(project, first, candidate)).toBe(onTrunk);
      expect((await workspaces.changes(project, first, onTrunk)).paths).toEqual(["model.txt"]);
      const folder = await workspaces.export(project, first, onTrunk);
      expect(await under.read(folder, "model.txt")).toBe("a book\n");
      expect(await under.read(folder, "README.md")).toBe("A shop.\n");
      expect(await under.trunk()).toBe(trunk);
    });

    it("answers one commit for two rounds with the same files, whose candidates differ, before and after the trunk moved", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const files = { "model.txt": "a book\n" };
      const one = await takeCandidateWithFiles(under, first, 1, files);
      const other = await takeCandidateWithFiles(under, first, 2, files);
      expect(other).not.toBe(one);

      const before = await workspaces.onTrunk(project, first, one);
      expect(await workspaces.onTrunk(project, first, other)).toBe(before);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const after = await workspaces.onTrunk(project, first, one);
      expect(await workspaces.onTrunk(project, first, other)).toBe(after);
      expect(after).not.toBe(before);
    });

    it("answers one commit for two streams with the same files, however many commits each made of them", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const atOnce = await takeCandidateWithFiles(under, first, 1, {
        "shelf.txt": "a shelf\n",
        "model.txt": "a book\n",
      });
      await sealed(under, second, { "model.txt": "a book\n" }, 1);
      await sealed(under, second, { "shelf.txt": "a shelf\n" }, 2);
      const inSteps = await takeCandidateWithFiles(under, second, 3, {});

      expect(await workspaces.onTrunk(project, second, inSteps)).toBe(
        await workspaces.onTrunk(project, first, atOnce),
      );
    });

    it("answers another commit for other files on the same trunk", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const book = await takeCandidateWithFiles(under, first, 1, { "model.txt": "a book\n" });
      const map = await takeCandidateWithFiles(under, first, 2, { "model.txt": "a map\n" });

      expect(await workspaces.onTrunk(project, first, map)).not.toBe(
        await workspaces.onTrunk(project, first, book),
      );
    });

    it("answers another commit for the same files on another commit of the trunk that holds the same files", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const candidate = await takeCandidateWithFiles(under, first, 1, { "model.txt": "a book\n" });
      const before = await workspaces.onTrunk(project, first, candidate);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await under.moveTrunk("README.md", STARTING_FILES["README.md"]);

      expect(await workspaces.onTrunk(project, first, candidate)).not.toBe(before);
    });

    it("answers a commit on the trunk that holds the files of both when the trunk moved elsewhere, the same one when asked again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const trunk = await under.trunk();
      const onTrunk = await workspaces.onTrunk(project, first, commit);

      expect(onTrunk).toMatch(/^[0-9a-f]{40}$/);
      expect(onTrunk).not.toBe(commit);
      expect(onTrunk).not.toBe(trunk);
      expect(await workspaces.onTrunk(project, first, commit)).toBe(onTrunk);
      // What it changed since it left the trunk is the work of the stream alone: it grew from the trunk as it is.
      expect((await workspaces.changes(project, first, onTrunk)).paths).toEqual(["model.txt"]);
      const folder = await workspaces.export(project, first, onTrunk);
      expect(await under.read(folder, "model.txt")).toBe("a book\n");
      expect(await under.read(folder, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.trunk()).toBe(trunk);
    });

    it("answers the candidate itself when it and the trunk changed the same lines", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "README.md", "A shop of books.\n");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      expect(await workspaces.onTrunk(project, first, commit)).toBe(commit);
    });

    it("leaves the workspace, its branch and the candidate that is kept as they were", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const taken = await workspaces.candidate(project, first, roundOf(1));
      await under.write(path, "late.txt", "written after the candidate\n");
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.onTrunk(project, first, taken.commit);

      expect(await under.read(path, "README.md")).toBe("A shop.\n");
      expect(await under.read(path, "late.txt")).toBe("written after the candidate\n");
      expect(await workspaces.candidate(project, first, roundOf(1))).toEqual(taken);
      // The seal commits the candidate that is kept, on the branch where it was: not on the trunk.
      const sealed = await workspaces.seal(project, first, labelOf(1));
      expect(await under.read(path, "README.md")).toBe("A shop.\n");
      expect(await under.read(path, "model.txt")).toBe("a book\n");
      expect((await workspaces.changes(project, first, sealed)).paths).toEqual(["model.txt"]);
    });
  });
}
