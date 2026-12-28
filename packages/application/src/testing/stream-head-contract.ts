import { describe, expect, it } from "vitest";
import { first, type MakeWorkspaces, STARTING_FILES, sealed, second } from "./workspaces-under-test.ts";

export function describeStreamHead(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked which commit the branch of a stream is at`, () => {
    it("answers the trunk it started from, then the commit of each seal, then the one it was rebased to", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      expect(await workspaces.streamHead(project, first)).toBe(await under.trunk());

      const model = await sealed(under, first, { "model.txt": "a book\n" }, 1);
      expect(await workspaces.streamHead(project, first)).toBe(model);
      const endpoint = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      expect(await workspaces.streamHead(project, first)).toBe(endpoint);

      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const outcome = await workspaces.integrate(project, first, endpoint);
      expect(outcome).toMatchObject({
        kind: "rebased",
        head: await workspaces.streamHead(project, first),
      });
      expect(await workspaces.streamHead(project, first)).not.toBe(endpoint);
    });

    it("answers the same when asked twice, whatever is loose in the folder, and leaves it and the trunk as they are", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const trunk = await under.trunk();
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await workspaces.locate(project, first);
      await under.write(path, "model.txt", "changed and never committed\n");
      await under.write(path, "notes.txt", "left by a run\n");

      expect(await workspaces.streamHead(project, first)).toBe(commit);
      expect(await workspaces.streamHead(project, first)).toBe(commit);
      expect(await under.read(path, "model.txt")).toBe("changed and never committed\n");
      expect(await under.read(path, "notes.txt")).toBe("left by a run\n");
      expect(await under.trunk()).toBe(trunk);
    });

    it("answers it for a stream that is shelved, and does not bring its folder back", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await workspaces.locate(project, first);
      await workspaces.shelve(project, first);

      expect(await workspaces.streamHead(project, first)).toBe(commit);
      expect(await under.read(path, "model.txt")).toBeUndefined();
    });

    it("fails for a stream that has no branch: one that never started, and one that is in the trunk", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, second);
      await expect(workspaces.streamHead(project, first)).rejects.toThrow(first);

      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      await workspaces.integrate(project, first, commit);
      await expect(workspaces.streamHead(project, first)).rejects.toThrow(first);
    });
  });
}
