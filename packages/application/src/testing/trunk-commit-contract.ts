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
} from "./workspaces-under-test.ts";

export function describeTrunkCommitUnder(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked which commit of the trunk is under the workspace of a stream`, () => {
    it("answers the trunk as it is for a stream that was just made ready, and nothing for one that was not", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await expect(workspaces.trunkCommitUnder(project, first)).rejects.toThrow(first);
      await workspaces.prepare(project, first);

      expect(await workspaces.trunkCommitUnder(project, first)).toBe(await under.trunk());
    });

    it("answers a stream that started earlier its own commit after the trunk moved, and a later stream the newer one", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await under.trunk();
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.prepare(project, second);

      expect(await under.trunk()).not.toBe(start);
      expect(await workspaces.trunkCommitUnder(project, first)).toBe(start);
      expect(await workspaces.trunkCommitUnder(project, second)).toBe(await under.trunk());
    });

    it("answers the same commit for a stream made ready again with no work, though the trunk moved meanwhile", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await under.trunk();
      await workspaces.prepare(project, first);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await workspaces.trunkHead(project)).not.toBe(start);
      await workspaces.prepare(project, first);

      expect(await workspaces.trunkCommitUnder(project, first)).toBe(start);
    });

    it("answers, for a candidate that was put on the newer trunk, that trunk and not the one under the workspace", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await under.trunk();
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const onNewer = await workspaces.onTrunk(project, first, commit);
      const newer = await under.trunk();
      await under.moveTrunk("README.md", "A shop, with better maps.\n");
      await workspaces.trunkHead(project);

      expect(await workspaces.trunkCommitUnder(project, first, onNewer)).toBe(newer);
      expect(await workspaces.trunkCommitUnder(project, first, commit)).toBe(start);
      expect(await workspaces.trunkCommitUnder(project, first)).toBe(start);
    });

    it("answers a stream that was replanted the trunk it was put on, also once its work is sealed and the trunk moved again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await under.trunk();
      await clashing(under);
      const replantedOn = await under.trunk();
      expect(await workspaces.trunkCommitUnder(project, second)).toBe(start);
      const { path } = await workspaces.replant(project, second);

      expect(replantedOn).not.toBe(start);
      expect(await workspaces.trunkCommitUnder(project, second)).toBe(replantedOn);
      await under.write(path, "prices.txt", "9\n");
      await workspaces.seal(project, second, labelOf(2));
      await under.moveTrunk("README.md", "A shop, with better maps.\n");
      await workspaces.prepare(project, first);
      expect(await workspaces.trunkCommitUnder(project, second)).toBe(replantedOn);
    });

    it("answers the same commit when asked twice, and changes nothing of the workspace or of the trunk", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await under.trunk();
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const taken = await workspaces.candidate(project, first, roundOf(1));
      await under.write(path, "model.txt", "a book, changed since\n");

      expect(await workspaces.trunkCommitUnder(project, first)).toBe(start);
      expect(await workspaces.trunkCommitUnder(project, first)).toBe(start);
      expect(await under.read(path, "model.txt")).toBe("a book, changed since\n");
      expect(await workspaces.keptCandidate(project, first)).toBe(taken.commit);
      expect(await under.trunk()).toBe(start);
    });

    it("brings back a workspace that was shelved, with what it held, and answers as before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await under.trunk();
      await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "notes.txt", "left by a run\n");
      await workspaces.shelve(project, first);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await under.read(path, "notes.txt")).toBeUndefined();

      expect(await workspaces.trunkCommitUnder(project, first)).toBe(start);
      expect(await under.read(path, "notes.txt")).toBe("left by a run\n");
      expect(await under.read(path, "model.txt")).toBe("a book\n");
    });
  });
}
