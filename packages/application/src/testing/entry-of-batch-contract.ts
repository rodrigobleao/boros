import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { onCommit, readStreamWithFiles } from "./own-commits.ts";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  third,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const BATCH = [first, second, third];

async function putThreeStreamsTogether(under: WorkspacesUnderTest) {
  const ofFirst = await sealed(under, first, { "model.txt": "a book\n" });
  const ownOfSecond = await sealed(under, second, { "endpoint.txt": "GET /books\n" });
  const ownOfThird = await sealed(under, third, { "notes.txt": "one\n" });
  const { workspaces, project } = under;
  await workspaces.putOwnCommitsOnTopOf(project, second, ownOfSecond, onCommit(ofFirst));
  const ofSecond = await workspaces.streamHead(project, second);
  await workspaces.putOwnCommitsOnTopOf(project, third, ownOfThird, onCommit(ofSecond));
  const ofThird = await workspaces.streamHead(project, third);
  return { ofFirst, ofSecond, ofThird };
}

async function readTrunkAndBatch(under: WorkspacesUnderTest) {
  const streams = [];
  for (const stream of BATCH) streams.push(await readStreamWithFiles(under, stream));
  return { trunk: await under.trunk(), offered: await under.offered(third), streams };
}

async function expectTwiceAndNothingMoved(
  under: WorkspacesUnderTest,
  project: ProjectConfig,
  verified: CommitId,
  answer: { readonly kind: "left_behind" | "round_owed" },
): Promise<void> {
  const before = await readTrunkAndBatch(under);
  for (const _time of ["first", "second"]) {
    const outcome = await under.workspaces.moveTrunkToLastOfBatch(project, third, verified);
    expect(outcome).toStrictEqual(answer);
    expect(await readTrunkAndBatch(under)).toEqual(before);
  }
  expect(await under.workspaces.trunkHead(project)).toBe(before.trunk);
}

function nameChecksAtRemote(project: ProjectConfig): ProjectConfig {
  const { remote, checks } = PROJECT_CHECKED_ONCE_WHOLE;
  return ProjectConfigSchema.parse({ ...project, remote: { ...remote, ...project.remote }, checks });
}

export function describeEntryOfBatch(name: string, make: MakeWorkspaces): void {
  describe(`${name}, moving the trunk to the last of the streams that enter together`, () => {
    it.each<{ asked: string; order: readonly StreamId[] }>([
      { asked: "the first", order: [first, second, third] },
      { asked: "the middle one", order: [second, third, first] },
      { asked: "the last", order: [third, second, first] },
    ])(
      "takes all of them and gives no workspace back, and each then merged with its own commit when $asked is asked first",
      async ({ order }) => {
        const under = await make(STARTING_FILES);
        const { workspaces, project } = under;
        const { ofFirst, ofSecond, ofThird } = await putThreeStreamsTogether(under);
        await workspaces.offer(project, third, ofThird);
        const before = await readTrunkAndBatch(under);

        const entered = { kind: "in_trunk", commit: ofThird };
        for (const _time of ["first", "second"]) {
          expect(await workspaces.moveTrunkToLastOfBatch(project, third, ofThird)).toStrictEqual(entered);
          expect(await readTrunkAndBatch(under)).toEqual({ ...before, trunk: ofThird });
        }

        const commits = new Map([
          [first, ofFirst],
          [second, ofSecond],
          [third, ofThird],
        ]);
        for (const stream of order) {
          const commit = commits.get(stream) ?? ofThird;
          const outcome = await workspaces.integrate(project, stream, commit);
          expect(outcome).toStrictEqual({ kind: "merged", commit });
          await expect(workspaces.locate(project, stream)).rejects.toThrow(stream);
        }
        expect(await under.trunk()).toBe(ofThird);
      },
    );

    it("answers the same when they gave their workspaces back and other work entered since", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { ofThird } = await putThreeStreamsTogether(under);
      await workspaces.moveTrunkToLastOfBatch(project, third, ofThird);
      await workspaces.integrate(project, third, ofThird);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const moved = await under.trunk();

      const again = await workspaces.moveTrunkToLastOfBatch(project, third, ofThird);
      expect(again).toStrictEqual({ kind: "in_trunk", commit: ofThird });
      expect(await under.trunk()).toBe(moved);
    });

    it("leaves every stream where it is when the trunk moved, and asks for no round of its files", async () => {
      const under = await make(STARTING_FILES);
      const { ofThird } = await putThreeStreamsTogether(under);
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      const answer = { kind: "left_behind" } as const;
      await expectTwiceAndNothingMoved(under, under.project, ofThird, answer);
      await expectTwiceAndNothingMoved(under, nameChecksAtRemote(under.project), ofThird, answer);
    });

    it("does not take a commit that the branch of the last is not at any more", async () => {
      const under = await make(STARTING_FILES);
      const { ofThird } = await putThreeStreamsTogether(under);
      await sealed(under, third, { "notes.txt": "two\n" }, 2);

      await expectTwiceAndNothingMoved(under, under.project, ofThird, { kind: "left_behind" });
    });

    it("fails for a last stream that has no workspace and is not in the trunk", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { ofThird } = await putThreeStreamsTogether(under);
      const trunk = await under.trunk();
      await workspaces.discard(project, third);

      await expect(workspaces.moveTrunkToLastOfBatch(project, third, ofThird)).rejects.toThrow(third);
      expect(await under.trunk()).toBe(trunk);
    });
  });

  describe(`${name}, moving the trunk to the last of a batch whose project names checks at the remote`, () => {
    it("owes a round until they passed the files of the last, and then takes all of them", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces } = under;
      const project = nameChecksAtRemote(under.project);
      const { ofSecond, ofThird } = await putThreeStreamsTogether(under);
      await expectTwiceAndNothingMoved(under, project, ofThird, { kind: "round_owed" });

      await workspaces.keepFilesPassedByRemoteChecks(project, second, ofThird);
      await workspaces.keepFilesPassedByRemoteChecks(project, third, ofSecond);
      await expectTwiceAndNothingMoved(under, project, ofThird, { kind: "round_owed" });

      await workspaces.keepFilesPassedByRemoteChecks(project, third, ofThird);
      const entered = { kind: "in_trunk", commit: ofThird };
      expect(await workspaces.moveTrunkToLastOfBatch(project, third, ofThird)).toStrictEqual(entered);
      expect(await under.trunk()).toBe(ofThird);
    });
  });
}
