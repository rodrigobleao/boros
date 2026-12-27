import { describe, expect, it } from "vitest";
import { first, labelOf, type MakeWorkspaces, STARTING_FILES, sealed } from "./workspaces-under-test.ts";

export function describePathsChangedBySeal(name: string, make: MakeWorkspaces): void {
  describe(`${name}, telling the paths that the step of a seal changed`, () => {
    it("answers what the first step changed since the stream left the trunk, the same when asked twice, and changes nothing", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.moveTrunk("trunk.txt", "other work\n");
      const commit = await sealed(under, first, {
        "model.txt": "a book\n",
        "README.md": "A shop of books.\n",
      });
      await under.write(path, "late.txt", "written after the seal\n");

      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["README.md", "model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["README.md", "model.txt"]);
      expect(await under.read(path, "late.txt")).toBe("written after the seal\n");
      expect(await workspaces.seal(project, first, labelOf(1))).toBe(commit);
    });

    it("answers for the second of two steps that change the same file that file, and nothing of the first", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n", "prices.txt": "12\n" }, 1);
      await sealed(under, first, { "model.txt": "a better book\n", "endpoint.txt": "GET /books\n" }, 2);

      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["endpoint.txt", "model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["endpoint.txt", "model.txt"]);
    });

    it("answers no path for a step that changed nothing, never the paths of the step before it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      await workspaces.seal(project, first, labelOf(1));
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual([]);

      await sealed(under, first, { "model.txt": "a book\n" }, 2);
      await sealed(under, first, {}, 3);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual([]);
    });

    it("answers for a step sealed again after a review the whole of its one commit: the first work and the repair", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "README.md": "A shop of books.\n" }, 1);
      const rejected = await sealed(under, first, { "model.txt": "a book\n" }, 2);
      await workspaces.clearAndKeepReviewed(project, first, rejected);
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "prices.txt", "12\n");
      await workspaces.seal(project, first, { ...labelOf(3), step: 1 });

      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(["model.txt", "prices.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(["model.txt", "prices.txt"]);
    });

    it("answers for a new step that takes the place of an earlier one what it changed on top of the commits of the steps it replaces, which stay", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "README.md": "A shop of books.\n" }, 1);
      await sealed(under, first, { "model.txt": "a book\n" }, 2);
      const reviewed = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 3);
      await workspaces.clearAndKeepReviewed(project, first, reviewed);
      const { path } = await workspaces.prepare(project, first);
      expect(await under.read(path, "model.txt")).toBe("a book\n");
      expect(await under.read(path, "endpoint.txt")).toBe("GET /books\n");
      await under.write(path, "prices.txt", "12\n");
      await workspaces.seal(project, first, { ...labelOf(4), step: 1 });

      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual(["prices.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual(["prices.txt"]);
      expect(await under.read(path, "endpoint.txt")).toBe("GET /books\n");
    });

    it("answers for a step what that step changed also once others were sealed after it, and after the trunk moved under them", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      await sealed(under, first, { "model.txt": "a better book\n", "endpoint.txt": "GET /books\n" }, 2);
      const verified = await sealed(under, first, { "page.txt": "Books\n" }, 3);
      const pathsOfEachStep = async () => [
        await workspaces.pathsChangedBySeal(project, first, 1),
        await workspaces.pathsChangedBySeal(project, first, 2),
        await workspaces.pathsChangedBySeal(project, first, 3),
        await workspaces.pathsChangedBySeal(project, first, 4),
      ];
      const changed = [["model.txt"], ["endpoint.txt", "model.txt"], ["page.txt"], []];
      expect(await pathsOfEachStep()).toEqual(changed);

      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await workspaces.integrate(project, first, verified)).toMatchObject({ kind: "rebased" });
      expect(await pathsOfEachStep()).toEqual(changed);
    });

    it("answers no path for a new step that changed nothing, never those of the step whose place it took", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "README.md": "A shop of books.\n" }, 1);
      await sealed(under, first, { "model.txt": "a book\n" }, 2);
      const reviewed = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 3);
      expect(await workspaces.seal(project, first, { ...labelOf(4), step: 1 })).toBe(reviewed);

      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["README.md"]);
      await under.moveTrunk("trunk.txt", "other work\n");
      expect(await workspaces.integrate(project, first, reviewed)).toMatchObject({ kind: "rebased" });
      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual([]);

      await sealed(under, first, { "page.txt": "Books\n" }, 5);
      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual([]);
      await workspaces.seal(project, first, { ...labelOf(6), step: 3 });
      expect(await workspaces.pathsChangedBySeal(project, first, 6)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 5)).toEqual(["page.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual([]);
    });

    it("answers for a repair that changed nothing what its step had changed, also once another step was sealed after it and the trunk moved", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      await workspaces.seal(project, first, { ...labelOf(2), step: 0 });
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["model.txt"]);

      await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 3);
      await workspaces.seal(project, first, { ...labelOf(4), step: 2 });
      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual(["endpoint.txt"]);
      const verified = await sealed(under, first, { "page.txt": "Books\n" }, 5);
      await under.moveTrunk("trunk.txt", "other work\n");
      expect(await workspaces.integrate(project, first, verified)).toMatchObject({ kind: "rebased" });
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 4)).toEqual(["endpoint.txt"]);
    });

    it("answers no path for a repair that took the work of its step back, nor for a seal that a later one of its step replaced", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "page.txt", "Books\n");
      await workspaces.seal(project, first, { ...labelOf(2), step: 0 });
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["model.txt", "page.txt"]);

      await under.remove(path, "model.txt");
      await under.remove(path, "page.txt");
      await workspaces.seal(project, first, { ...labelOf(3), step: 0 });
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual([]);
    });

    it("takes no ask for another whose number ends the same", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 11);

      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 11)).toEqual(["model.txt"]);
    });

    it("answers for work put on top of the trunk again what its one new commit holds, and no path for the steps that went into it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.replant(project, first);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual([]);

      await workspaces.seal(project, first, { ...labelOf(3), step: 1 });
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(["endpoint.txt", "model.txt"]);
    });

    it("answers a file removed, a file added and a rename as one that went and one that came, from the root of the repository", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.remove(path, "prices.txt");
      await under.remove(path, "README.md");
      await under.write(path, "docs/README.md", "A shop.\n");
      await under.write(path, "src/shop/model.txt", "a book\n");
      await workspaces.seal(project, first, labelOf(1));
      const paths = ["README.md", "docs/README.md", "prices.txt", "src/shop/model.txt"];

      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(paths);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(paths);
    });

    it("answers after the trunk moved under the stream what each step itself changed, and for a repair the first work with it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const verified = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await workspaces.integrate(project, first, verified)).toMatchObject({ kind: "rebased" });
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["endpoint.txt"]);

      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "prices.txt", "12\n");
      const repaired = await workspaces.seal(project, first, { ...labelOf(3), step: 1 });
      const paths = ["endpoint.txt", "prices.txt"];
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(paths);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(paths);

      await under.moveTrunk("trunk.txt", "other work\n");
      expect(await workspaces.integrate(project, first, repaired)).toMatchObject({ kind: "rebased" });
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(paths);
    });

    it("answers a file that the step removed also after the trunk moved under the stream, and the file stays removed", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.remove(path, "prices.txt");
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await workspaces.integrate(project, first, verified)).toMatchObject({ kind: "rebased" });

      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt", "prices.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt", "prices.txt"]);
      expect(await under.read(path, "prices.txt")).toBeUndefined();
    });

    it("answers for a stream that is shelved what it answered before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" });
      await workspaces.shelve(project, first);

      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
    });
  });
}
