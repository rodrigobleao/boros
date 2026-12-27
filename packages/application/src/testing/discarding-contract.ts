import { describe, expect, it } from "vitest";
import { clashing } from "./trunk-contract.ts";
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

async function streamWithEverything(under: WorkspacesUnderTest, stream: typeof first) {
  const { workspaces, project } = under;
  await sealed(under, stream, { "model.txt": "a book\n" });
  const { path } = await workspaces.reopen(project, stream);
  await under.write(path, "notes.txt", "left by a run\n");
  const { commit } = await workspaces.candidate(project, stream, roundOf(1));
  const copy = await workspaces.export(project, stream, commit);
  await workspaces.keepFilesPassedByRemoteChecks(project, stream, commit);
  return { path, copy, commit };
}

async function readEachFolder(under: WorkspacesUnderTest, folders: readonly string[]) {
  return Promise.all(folders.map((folder) => under.read(folder, "model.txt")));
}

export function describeDiscarding(name: string, make: MakeWorkspaces): void {
  describe(`${name}, discarding a stream that never enters the trunk`, () => {
    it("gives back its folder and the copy of its candidate, asked twice, and the trunk stays where it was", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const trunk = await under.trunk();
      const { path, copy } = await streamWithEverything(under, first);
      expect(await readEachFolder(under, [path, copy])).toEqual(["a book\n", "a book\n"]);

      for (const _time of ["first", "second"]) {
        await workspaces.discard(project, first);
        expect(await readEachFolder(under, [path, copy])).toEqual([undefined, undefined]);
        await expect(workspaces.locate(project, first)).rejects.toThrow(first);
        expect(await under.trunk()).toBe(trunk);
      }
    });

    it("changes nothing for a stream that has no workspace, asked twice", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const trunk = await under.trunk();
      await workspaces.discard(project, first);
      await workspaces.discard(project, first);

      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
      expect(await under.trunk()).toBe(trunk);
      const { path } = await workspaces.prepare(project, first);
      expect(await under.read(path, "README.md")).toBe("A shop.\n");
    });

    it("lets the same stream start again from the trunk as it is then, with no commit, candidate, seal or files that passed of before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path, commit: passed } = await streamWithEverything(under, first);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, passed)).toBe(true);
      await workspaces.discard(project, first);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, passed)).toBe(false);
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      expect(await workspaces.prepare(project, first)).toEqual({ stream: first, path });
      expect(await under.read(path, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.read(path, "model.txt")).toBeUndefined();
      expect(await under.read(path, "notes.txt")).toBeUndefined();
      expect(await workspaces.trunkCommitUnder(project, first)).toBe(await under.trunk());
      expect(await workspaces.keptCandidate(project, first)).toBeUndefined();

      await under.write(path, "endpoint.txt", "GET /books\n");
      const commit = await workspaces.seal(project, first, labelOf(1));
      expect((await workspaces.changes(project, first, commit)).paths).toEqual(["endpoint.txt"]);
    });

    it("gives back a stream that is shelved, and nothing brings back what its folder held", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await streamWithEverything(under, first);
      await workspaces.shelve(project, first);
      await workspaces.discard(project, first);

      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
      await workspaces.prepare(project, first);
      expect(await under.read(path, "README.md")).toBe("A shop.\n");
      expect(await under.read(path, "model.txt")).toBeUndefined();
    });

    it("gives back a stream that was replanted, and none of its work is left to replant", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await clashing(under);
      await workspaces.replant(project, second);
      expect(await workspaces.marksLeft(project, second)).toHaveLength(2);
      await workspaces.discard(project, second);

      await workspaces.prepare(project, second);
      expect(await workspaces.marksLeft(project, second)).toEqual([]);
      const { path } = await workspaces.replant(project, second);
      expect(await under.read(path, "notes.txt")).toBeUndefined();
      expect(await under.read(path, "prices.txt")).toBe("12\n");
      expect(await workspaces.marksLeft(project, second)).toEqual([]);
    });

    it("touches no other stream: one at work keeps its folder, its candidate and its commits, and one that is shelved comes back", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await streamWithEverything(under, first);
      const { path, copy, commit } = await streamWithEverything(under, second);
      await workspaces.discard(project, first);

      expect(await workspaces.locate(project, second)).toEqual({ stream: second, path });
      expect(await readEachFolder(under, [path, copy])).toEqual(["a book\n", "a book\n"]);
      expect(await under.read(path, "notes.txt")).toBe("left by a run\n");
      expect(await workspaces.keptCandidate(project, second)).toBe(commit);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, second, commit)).toBe(true);

      await workspaces.shelve(project, second);
      await workspaces.discard(project, first);
      await workspaces.reopen(project, second);
      expect(await under.read(path, "notes.txt")).toBe("left by a run\n");
      const next = await workspaces.seal(project, second, labelOf(2));
      expect((await workspaces.changes(project, second, next)).paths).toEqual(["model.txt", "notes.txt"]);
    });
  });
}
