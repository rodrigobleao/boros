import { CommitIdSchema, readPatchByFile } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
} from "./workspaces-under-test.ts";

export function describePatchBroughtIntoTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, reading what a stream brought into the trunk`, () => {
    it("gives the patch of every step of the stream and of nothing else, the same text when asked again after the trunk moved", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n", "README.md": "A shop.\nWith maps.\n" }, 1);
      await sealed(under, first, { "model.txt": "a better book\n" }, 2);
      const merged = await sealed(under, first, { "prices.txt": "12\n" }, 3);
      expect(await workspaces.integrate(project, first, merged)).toEqual({ kind: "merged", commit: merged });
      const patch = await workspaces.patchBroughtIntoTrunk(project, first, merged);

      expect(readPatchByFile(patch)).toEqual({
        addedLines: [
          { file: { kind: "named", path: "README.md" }, line: 2, text: "With maps." },
          { file: { kind: "named", path: "model.txt" }, line: 1, text: "a better book" },
          { file: { kind: "named", path: "prices.txt" }, line: 1, text: "12" },
        ],
        removedCountByOldPath: new Map([["prices.txt", 1]]),
        hunksByNewPath: new Map([
          ["README.md", [{ newStart: 1, newCount: 2, rows: [" A shop.", "+With maps."] }]],
          ["model.txt", [{ newStart: 1, newCount: 1, rows: ["+a better book"] }]],
          ["prices.txt", [{ newStart: 1, newCount: 1, rows: ["-10", "+12"] }]],
        ]),
      });
      expect(await workspaces.patchBroughtIntoTrunk(project, first, merged)).toBe(patch);

      const next = await sealed(under, second, { "model.txt": "a map\n" });
      expect(await workspaces.integrate(project, second, next)).toEqual({ kind: "merged", commit: next });
      expect(await workspaces.patchBroughtIntoTrunk(project, first, merged)).toBe(patch);
      const patchOfNext = await workspaces.patchBroughtIntoTrunk(project, second, next);
      expect(readPatchByFile(patchOfNext).hunksByNewPath).toEqual(
        new Map([["model.txt", [{ newStart: 1, newCount: 1, rows: ["-a better book", "+a map"] }]]]),
      );
    });

    it("leaves out what other work brought first, for a stream that was put on top of it, and needs and makes no workspace", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const left = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const outcome = await workspaces.integrate(project, first, left);
      if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);
      await workspaces.integrate(project, first, outcome.head);
      const patch = await workspaces.patchBroughtIntoTrunk(project, first, outcome.head);

      expect(readPatchByFile(patch).addedLines).toEqual([
        { file: { kind: "named", path: "endpoint.txt" }, line: 1, text: "GET /books" },
        { file: { kind: "named", path: "model.txt" }, line: 1, text: "a book" },
      ]);
      expect(await under.trunk()).toBe(outcome.head);
      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
    });

    it("is empty for a stream that changed nothing, whatever entered before it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const before = await sealed(under, second, { "model.txt": "a book\n" });
      await workspaces.integrate(project, second, before);
      await workspaces.prepare(project, first);
      const merged = await workspaces.seal(project, first, labelOf(1));
      expect(await workspaces.integrate(project, first, merged)).toEqual({ kind: "merged", commit: before });

      expect(await workspaces.patchBroughtIntoTrunk(project, first, merged)).toBe("");
    });

    it("refuses a commit that is not on the trunk, whether the repository holds it or not", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const waiting = await sealed(under, first, { "model.txt": "a book\n" });
      const unknown = CommitIdSchema.parse("f".repeat(40));

      for (const commit of [waiting, unknown]) {
        await expect(workspaces.patchBroughtIntoTrunk(project, first, commit)).rejects.toThrow(
          `The commit ${commit} of the stream ${first} is not on the trunk of the project ${project.id}.`,
        );
      }
    });
  });
}
