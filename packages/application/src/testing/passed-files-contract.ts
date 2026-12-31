import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeRoundOwedBeforeTrunk } from "./round-owed-contract.ts";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

async function candidateWith(
  under: WorkspacesUnderTest,
  stream: StreamId,
  round: number,
  files: Readonly<Record<string, string>>,
): Promise<CommitId> {
  const { path } = await under.workspaces.reopen(under.project, stream);
  for (const [file, content] of Object.entries(files)) await under.write(path, file, content);
  return (await under.workspaces.candidate(under.project, stream, roundOf(round))).commit;
}

export function describeFilesPassedByRemoteChecks(name: string, make: MakeWorkspaces): void {
  describe(`${name}, keeping the files of a stream that the remote checks passed`, () => {
    it("knows none before any is kept, and then the same files under another commit, kept twice and asked twice", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const passed = await candidateWith(under, first, 1, { "model.txt": "a book\n" });
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, passed)).toBe(false);

      await workspaces.keepFilesPassedByRemoteChecks(project, first, passed);
      await workspaces.keepFilesPassedByRemoteChecks(project, first, passed);
      const renewed = await workspaces.renewCandidate(project, first, roundOf(2));
      expect(renewed).not.toBe(passed);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, passed)).toBe(true);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, renewed)).toBe(true);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, renewed)).toBe(true);
    });

    it("knows the files again once the stream is rebased on the trunk that they were judged on, and not when the trunk moved with others", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const candidate = await candidateWith(under, first, 1, { "model.txt": "a book\n" });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const judged = await workspaces.onTrunk(project, first, candidate);
      await workspaces.keepFilesPassedByRemoteChecks(project, first, judged);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, candidate)).toBe(false);

      const sealed = await workspaces.seal(project, first, labelOf(1));
      expect(await workspaces.integrate(project, first, sealed)).toMatchObject({ kind: "rebased" });
      const rebased = await candidateWith(under, first, 2, {});
      const again = await workspaces.onTrunk(project, first, rebased);
      expect(again).not.toBe(judged);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, again)).toBe(true);

      await under.moveTrunk("prices.txt", "12\n");
      const moved = await workspaces.onTrunk(project, first, rebased);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, moved)).toBe(false);
    });

    it("does not know files that say something else, one that is new and empty, or one that is gone", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const passed = await candidateWith(under, first, 1, { "model.txt": "a book\n" });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, passed);

      const changed = await candidateWith(under, first, 2, { "model.txt": "a better book\n" });
      const longer = await candidateWith(under, first, 3, { "model.txt": "a book\n", "empty.txt": "" });
      const { path } = await workspaces.locate(project, first);
      await under.remove(path, "empty.txt");
      await under.remove(path, "prices.txt");
      const shorter = await candidateWith(under, first, 4, {});
      for (const other of [changed, longer, shorter]) {
        expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, other)).toBe(false);
      }
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, passed)).toBe(true);
    });

    it("keeps them for one stream: another one that holds the same files has none", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const passed = await candidateWith(under, first, 1, { "model.txt": "a book\n" });
      const same = await candidateWith(under, second, 1, { "model.txt": "a book\n" });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, passed);

      expect(await workspaces.hasFilesPassedByRemoteChecks(project, second, same)).toBe(false);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, same)).toBe(true);
    });

    it("keeps the last ones that passed, in the place of the ones before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const before = await candidateWith(under, first, 1, { "model.txt": "a book\n" });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, before);
      const later = await candidateWith(under, first, 2, { "model.txt": "a better book\n" });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, later);

      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, later)).toBe(true);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, before)).toBe(false);
    });

    it("keeps nothing of a stream that entered the trunk, also when the order to enter is given twice", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const passed = await candidateWith(under, first, 1, { "model.txt": "a book\n" });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, passed);
      const commit = await workspaces.seal(project, first, labelOf(1));
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, commit)).toBe(true);

      expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, commit)).toBe(false);
      expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, commit)).toBe(false);
    });
  });
  describeRoundOwedBeforeTrunk(name, make);
}
