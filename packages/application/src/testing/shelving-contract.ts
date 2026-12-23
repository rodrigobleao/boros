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

/**
 * The first stream in the middle of its second step: a step is sealed, and on top of it the folder
 * holds work that no commit holds, a file of the project changed and a new file in a new folder.
 * Answers the commit of the first step and the folder.
 */
async function midway(under: WorkspacesUnderTest) {
  const commit = await sealed(under, first, { "model.txt": "a book\n" });
  const { path } = await under.workspaces.reopen(under.project, first);
  await under.write(path, "README.md", "A shop, half described.\n");
  await under.write(path, "notes/half-done.txt", "left by a run\n");
  return { commit, path };
}

/** What the folder of that stream holds, read file by file. */
async function heldIn(under: WorkspacesUnderTest, path: string) {
  const files = ["README.md", "prices.txt", "model.txt", "notes/half-done.txt"];
  return Promise.all(files.map((file) => under.read(path, file)));
}

const MIDWAY = ["A shop, half described.\n", "10\n", "a book\n", "left by a run\n"];
const GONE = [undefined, undefined, undefined, undefined];

/** The half of the contract of the workspaces that is about a stream that stopped for long, and gives its folder back. */
export function describeShelving(name: string, make: MakeWorkspaces): void {
  describe(`${name}, shelving the workspace of a stream that stopped for long`, () => {
    it("gives the folder back and, opened again, holds what it held, with what no commit holds still loose", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { commit, path } = await midway(under);

      await workspaces.shelve(project, first);
      expect(await heldIn(under, path)).toEqual(GONE);

      expect(await workspaces.reopen(project, first)).toEqual({ stream: first, path });
      expect(await heldIn(under, path)).toEqual(MIDWAY);
      // Loose as before: the next seal commits it as the work of its step, on top of the step before.
      const next = await workspaces.seal(project, first, labelOf(2));
      expect(next).not.toBe(commit);
      expect((await workspaces.changes(project, first, commit)).paths).toEqual(["model.txt"]);
      expect((await workspaces.changes(project, first, next)).paths).toEqual([
        "README.md",
        "model.txt",
        "notes/half-done.txt",
      ]);
    });

    it("changes nothing when it is asked twice, nor for a stream that has no workspace", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.shelve(project, second);
      await expect(workspaces.locate(project, second)).rejects.toThrow(second);

      const { path } = await midway(under);
      await workspaces.shelve(project, first);
      await workspaces.shelve(project, first);
      expect(await heldIn(under, path)).toEqual(GONE);
      await workspaces.reopen(project, first);
      expect(await heldIn(under, path)).toEqual(MIDWAY);

      // Shelved once more after it came back, it comes back once more.
      await workspaces.shelve(project, first);
      expect(await heldIn(under, path)).toEqual(GONE);
      expect(await workspaces.locate(project, first)).toEqual({ stream: first, path });
      expect(await heldIn(under, path)).toEqual(MIDWAY);
    });
  });

  describe(`${name}, asked for the workspace of a stream that is shelved`, () => {
    it("locates it where it was, with what it held", async () => {
      const under = await make(STARTING_FILES);
      const { path } = await midway(under);
      await under.workspaces.shelve(under.project, first);

      expect(await under.workspaces.locate(under.project, first)).toEqual({ stream: first, path });
      expect(await heldIn(under, path)).toEqual(MIDWAY);
    });

    it("makes it ready for a new step: what the stream committed is there, and what was loose is discarded", async () => {
      const under = await make(STARTING_FILES);
      const { path } = await midway(under);
      await under.workspaces.shelve(under.project, first);

      expect(await under.workspaces.prepare(under.project, first)).toEqual({ stream: first, path });
      expect(await heldIn(under, path)).toEqual(["A shop.\n", "10\n", "a book\n", undefined]);
    });

    it("takes the candidate of a round from what the folder held, and copies it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await midway(under);
      await workspaces.shelve(project, first);
      const { commit } = await workspaces.candidate(project, first, roundOf(1));

      await workspaces.shelve(project, first);
      const folder = await workspaces.export(project, first, commit);
      expect(await heldIn(under, folder)).toEqual(MIDWAY);
      // Asked again by the same round, shelved once more, it is the same candidate.
      await workspaces.shelve(project, first);
      expect((await workspaces.candidate(project, first, roundOf(1))).commit).toBe(commit);
    });

    it("seals the step with what the folder held", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { commit, path } = await midway(under);
      await workspaces.shelve(project, first);

      const next = await workspaces.seal(project, first, labelOf(2));
      expect(next).not.toBe(commit);
      expect((await workspaces.changes(project, first, next)).paths).toEqual([
        "README.md",
        "model.txt",
        "notes/half-done.txt",
      ]);
      expect(await heldIn(under, path)).toEqual(MIDWAY);
    });

    it("takes it into the trunk with no run before it, as a stream that stopped while it waited to be let in", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      await workspaces.shelve(project, first);

      expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
      expect(await under.trunk()).toBe(commit);
      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
    });

    it("puts on top of the trunk a stream that the trunk left behind while it was shelved", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      await workspaces.shelve(project, first);
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      const outcome = await workspaces.integrate(project, first, commit);
      expect(outcome).toMatchObject({ kind: "rebased" });
      const { path } = await workspaces.locate(project, first);
      expect(await under.read(path, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.read(path, "model.txt")).toBe("a book\n");
    });

    it("replants it, and reads the marks that a replanting left before it was shelved", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await clashing(under);
      await workspaces.shelve(project, second);

      const { path } = await workspaces.replant(project, second);
      const marks = await workspaces.marksLeft(project, second);
      expect(marks).toHaveLength(2);
      await under.write(path, "notes.txt", "settled so far\n");
      await workspaces.shelve(project, second);
      expect(await under.read(path, "prices.txt")).toBeUndefined();

      expect(await workspaces.marksLeft(project, second)).toEqual(marks);
      expect(await under.read(path, "prices.txt")).toMatch(/^<{7} [^\n]*\n12\n={7}\n8\n>{7} [^\n]*\n$/);
      // A replanting that ended is not done again when the stream goes on: what a run settled since stays.
      await workspaces.shelve(project, second);
      await workspaces.reopen(project, second);
      expect(await under.read(path, "notes.txt")).toBe("settled so far\n");
      expect(await workspaces.marksLeft(project, second)).toEqual(marks);
    });
  });
}
