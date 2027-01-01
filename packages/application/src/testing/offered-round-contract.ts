import type { CommitId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { first, type MakeWorkspaces, roundOf, STARTING_FILES, second } from "./workspaces-under-test.ts";

export function describeOfferedRounds(name: string, make: MakeWorkspaces): void {
  async function takeCandidate() {
    const under = await make(STARTING_FILES);
    const { workspaces, project } = under;
    const { path } = await workspaces.prepare(project, first);
    await under.write(path, "model.txt", "a book\n");
    const { commit } = await workspaces.candidate(project, first, roundOf(1));
    const findTwice = async (candidate: CommitId, stream = first) => {
      const found = await workspaces.findOfferedRound(project, stream, candidate);
      expect(await workspaces.findOfferedRound(project, stream, candidate)).toBe(found);
      return found;
    };
    return { ...under, commit, findTwice };
  }

  describe(`${name}, looking for the round of a candidate that the remote holds`, () => {
    it("finds none when the stream offered nothing, whatever another one offered", async () => {
      const { workspaces, project, commit, findTwice } = await takeCandidate();
      expect(await findTwice(commit)).toBeUndefined();
      await workspaces.offer(project, second, commit);
      expect(await findTwice(commit)).toBeUndefined();
      expect(await findTwice(commit, second)).toBe(commit);
    });

    it("finds the candidate itself, also once the trunk moved, and sends and moves nothing", async () => {
      const { workspaces, project, commit, findTwice, moveTrunk, trunk, offered } = await takeCandidate();
      await workspaces.offer(project, first, commit);
      expect(await findTwice(commit)).toBe(commit);
      await moveTrunk("README.md", "A shop, with maps.\n");
      const moved = await trunk();
      expect(await findTwice(commit)).toBe(commit);
      expect(await offered(first)).toBe(commit);
      expect(await trunk()).toBe(moved);
      expect(await workspaces.keptCandidate(project, first)).toBe(commit);
    });

    it("finds the candidate put on the trunk, also once the trunk moved since, and not one that was only made", async () => {
      const { workspaces, project, commit, findTwice, moveTrunk } = await takeCandidate();
      await moveTrunk("README.md", "A shop, with maps.\n");
      const round = await workspaces.onTrunk(project, first, commit);
      expect(await findTwice(commit)).toBeUndefined();
      await workspaces.offer(project, first, round);
      expect(await findTwice(commit)).toBe(round);

      await moveTrunk("prices.txt", "12\n");
      const onNewer = await workspaces.onTrunk(project, first, commit);
      expect(onNewer).not.toBe(round);
      expect(await findTwice(commit)).toBe(round);
      await workspaces.offer(project, first, onNewer);
      expect(await findTwice(commit)).toBe(onNewer);
    });

    it("finds none when the remote holds another candidate, as it is or put on the trunk, though its files are the same", async () => {
      const { workspaces, project, commit, findTwice, moveTrunk } = await takeCandidate();
      await workspaces.offer(project, first, commit);
      const renewed = await workspaces.renewCandidate(project, first, roundOf(2));
      expect(await findTwice(renewed)).toBeUndefined();
      await moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.offer(project, first, await workspaces.onTrunk(project, first, commit));
      expect(await findTwice(renewed)).toBeUndefined();
    });

    it("finds none on a commit that the trunk does not hold any more", async () => {
      const { workspaces, project, commit, findTwice, moveTrunk, moveTrunkBackTo } = await takeCandidate();
      const before = await workspaces.trunkHead(project);
      await moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.offer(project, first, await workspaces.onTrunk(project, first, commit));
      await moveTrunkBackTo(before);
      expect(await workspaces.trunkHead(project)).toBe(before);
      expect(await findTwice(commit)).toBeUndefined();
    });
  });
}
