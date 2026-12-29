import { describe, expect, it } from "vitest";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  second,
} from "./workspaces-under-test.ts";

/**
 * The candidate that a round of gates took, as it is kept for the checks at the remote that come
 * after those gates: asked for as it was taken, and taken anew with the same files by another round.
 */
export function describeKeptCandidates(name: string, make: MakeWorkspaces): void {
  describe(`${name}, keeping the candidate of a round of gates`, () => {
    it("is kept as it was taken, whatever was written since, until the step is sealed, and changes nothing when it is asked for", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      expect(await workspaces.keptCandidate(project, first)).toBeUndefined();
      const taken = await workspaces.candidate(project, first, roundOf(1));
      await under.write(path, "model.txt", "a book, changed by a gate\n");

      expect(await workspaces.keptCandidate(project, first)).toBe(taken.commit);
      expect(await workspaces.keptCandidate(project, first)).toBe(taken.commit);
      expect(await under.read(path, "model.txt")).toBe("a book, changed by a gate\n");
      const other = await workspaces.candidate(project, first, roundOf(2));
      expect(await workspaces.keptCandidate(project, first)).toBe(other.commit);

      // The one of a stream is never answered to another.
      await workspaces.prepare(project, second);
      expect(await workspaces.keptCandidate(project, second)).toBeUndefined();
      await workspaces.seal(project, first, labelOf(1));
      expect(await workspaces.keptCandidate(project, first)).toBeUndefined();
    });

    it("is taken anew by another round with the same files, whatever was written since, and is then the one that sealing commits", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const taken = await workspaces.candidate(project, first, roundOf(1));
      await under.write(path, "model.txt", "a book, changed by a gate\n");
      await under.write(path, "late.txt", "written by a gate\n");
      const renewed = await workspaces.renewCandidate(project, first, roundOf(2));

      expect(renewed).toMatch(/^[0-9a-f]{40}$/);
      expect(renewed).not.toBe(taken.commit);
      expect(await workspaces.renewCandidate(project, first, roundOf(2))).toBe(renewed);
      expect(await workspaces.renewCandidate(project, first, roundOf(3))).not.toBe(renewed);
      expect(await workspaces.renewCandidate(project, first, roundOf(2))).toBe(renewed);
      const folder = await workspaces.export(project, first, renewed);
      expect(await under.read(folder, "model.txt")).toBe("a book\n");
      expect(await under.read(folder, "late.txt")).toBeUndefined();
      expect(await under.read(path, "late.txt")).toBe("written by a gate\n");

      const commit = await workspaces.seal(project, first, labelOf(1));
      expect((await workspaces.changes(project, first, commit)).paths).toEqual(["model.txt"]);
      expect(await under.read(path, "model.txt")).toBe("a book\n");
    });

    it("is taken anew of the sealed files alone by each round that follows a seal, once the workspace is prepared, and leaves the branch at the seal", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      await workspaces.candidate(project, first, roundOf(1));
      const sealed = await workspaces.seal(project, first, labelOf(1));

      const renewed: string[] = [];
      for (const round of [2, 3]) {
        await under.write(path, "model.txt", "a book, changed after the seal\n");
        await under.write(path, "late.txt", "written after the seal\n");
        await workspaces.prepare(project, first);
        const commit = await workspaces.renewCandidate(project, first, roundOf(round));
        await workspaces.prepare(project, first);
        expect(await workspaces.renewCandidate(project, first, roundOf(round))).toBe(commit);
        const folder = await workspaces.export(project, first, commit);
        expect(await under.read(folder, "model.txt")).toBe("a book\n");
        expect(await under.read(folder, "late.txt")).toBeUndefined();
        renewed.push(commit);
      }
      expect(new Set([sealed, ...renewed]).size).toBe(3);
      expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    });

    it("is taken anew of what the workspace holds when none is kept", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const renewed = await workspaces.renewCandidate(project, first, roundOf(1));

      const folder = await workspaces.export(project, first, renewed);
      expect(await under.read(folder, "model.txt")).toBe("a book\n");
      expect(await under.read(folder, "README.md")).toBe("A shop.\n");
    });
  });
}
