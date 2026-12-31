import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const ROUND_OWED = { kind: "round_owed" } as const;
const BOOK = { "model.txt": "a book\n" };

function enterOnlyIfFilesPassed(under: WorkspacesUnderTest, stream: StreamId, verified: CommitId) {
  return under.workspaces.integrate(under.project, stream, verified, ROUND_OWED);
}

async function readTrunkAndStream(under: WorkspacesUnderTest, stream: StreamId) {
  const { workspaces, project } = under;
  const { path } = await workspaces.locate(project, stream);
  return {
    trunk: await under.trunk(),
    trunkOfBoros: await workspaces.trunkHead(project),
    head: await workspaces.streamHead(project, stream),
    offered: await under.offered(stream),
    model: await under.read(path, "model.txt"),
  };
}

async function expectRoundOwedTwice(under: WorkspacesUnderTest, stream: StreamId, verified: CommitId) {
  const before = await readTrunkAndStream(under, stream);
  for (const _time of ["first", "second"]) {
    expect(await enterOnlyIfFilesPassed(under, stream, verified)).toStrictEqual(ROUND_OWED);
    expect(await readTrunkAndStream(under, stream)).toEqual(before);
  }
  expect(before.head).toBe(verified);
  expect(before.trunk).not.toBe(verified);
}

async function expectMergedTwice(under: WorkspacesUnderTest, stream: StreamId, commit: CommitId) {
  for (const _time of ["first", "second"]) {
    expect(await enterOnlyIfFilesPassed(under, stream, commit)).toStrictEqual({ kind: "merged", commit });
    expect(await under.trunk()).toBe(commit);
  }
}

export function describeRoundOwedBeforeTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, letting a stream in only when the remote checks passed its very files`, () => {
    it("answers that a round is owed while they did not pass and moves nothing, and lets it in once they did", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, BOOK);
      await workspaces.offer(project, first, commit);
      await expectRoundOwedTwice(under, first, commit);

      await workspaces.keepFilesPassedByRemoteChecks(project, first, commit);
      await expectMergedTwice(under, first, commit);
    });

    it("compares the files and not the commits: the same files may have passed as another commit", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const { commit: judged } = await workspaces.candidate(project, first, roundOf(1));
      await workspaces.keepFilesPassedByRemoteChecks(project, first, judged);

      const commit = await sealed(under, first, {});
      expect(commit).not.toBe(judged);
      await expectMergedTwice(under, first, commit);
    });

    it("does not count the files that passed for another stream, or for this one before its files changed", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const before = await sealed(under, first, BOOK, 1);
      const ofOther = await sealed(under, second, { ...BOOK, "endpoint.txt": "GET /books\n" });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, before);
      await workspaces.keepFilesPassedByRemoteChecks(project, second, ofOther);

      const changed = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      await expectRoundOwedTwice(under, first, changed);
    });

    it("lets a stream in as ever when it is not asked so, whatever passed", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, BOOK);
      expect(await workspaces.hasFilesPassedByRemoteChecks(project, first, commit)).toBe(false);

      expect(await workspaces.integrate(project, first, commit)).toStrictEqual({ kind: "merged", commit });
      expect(await under.trunk()).toBe(commit);
    });
  });

  describeTrunkMovedBeforeOwedRound(name, make);
  describeEnteredStreamsOweNoRound(name, make);
}

function describeTrunkMovedBeforeOwedRound(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asking for no round of files that the trunk left behind`, () => {
    it.each([
      { said: "did not pass", hadPassed: false },
      { said: "passed on the trunk before", hadPassed: true },
    ])(
      "puts a stream whose files $said on top of the trunk, where a round is owed",
      async ({ hadPassed }) => {
        const under = await make(STARTING_FILES);
        const { workspaces, project } = under;
        const verified = await sealed(under, first, BOOK);
        if (hadPassed) await workspaces.keepFilesPassedByRemoteChecks(project, first, verified);
        await under.moveTrunk("README.md", "A shop, with maps.\n");
        const moved = await under.trunk();

        const outcome = await enterOnlyIfFilesPassed(under, first, verified);
        const head = await workspaces.streamHead(project, first);
        expect(outcome).toStrictEqual({ kind: "rebased", head, onto: moved });
        expect(head).not.toBe(verified);
        expect(await enterOnlyIfFilesPassed(under, first, verified)).toStrictEqual(outcome);
        expect(await under.trunk()).toBe(moved);
        await expectRoundOwedTwice(under, first, head);
      },
    );

    it("lets in a stream that is put on top of the trunk that its files passed on", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const verified = await sealed(under, first, BOOK);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const judged = await workspaces.onTrunk(project, first, verified);
      await workspaces.keepFilesPassedByRemoteChecks(project, first, judged);

      expect(await enterOnlyIfFilesPassed(under, first, verified)).toMatchObject({ kind: "rebased" });
      const head = await workspaces.streamHead(project, first);
      expect(head).not.toBe(judged);
      await expectMergedTwice(under, first, head);
    });

    it("answers the clash of a stream whose files did not pass, as often as it is asked, and moves nothing", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { ...BOOK, "prices.txt": "8\n" });
      await under.moveTrunk("prices.txt", "12\n");
      const before = await readTrunkAndStream(under, first);

      for (const _time of ["first", "second"]) {
        expect(await enterOnlyIfFilesPassed(under, first, verified)).toStrictEqual({
          kind: "conflict",
          clashing: { count: 1, paths: ["prices.txt"] },
        });
        expect(await readTrunkAndStream(under, first)).toEqual(before);
      }
    });
  });
}

function describeEnteredStreamsOweNoRound(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asking for no round of a stream that the trunk holds already`, () => {
    it("answers that it merged when it still has its workspace, though its files never passed", async () => {
      const under = await make(STARTING_FILES);
      const commit = await sealed(under, first, BOOK);
      await under.workspaces.offer(under.project, first, commit);
      await under.moveTrunkBackTo(commit);

      await expectMergedTwice(under, first, commit);
      await expect(under.workspaces.locate(under.project, first)).rejects.toThrow(first);
    });

    it("answers that it merged when it entered without being asked so and gave its workspace back", async () => {
      const under = await make(STARTING_FILES);
      const commit = await sealed(under, first, BOOK);
      await under.workspaces.integrate(under.project, first, commit);

      await expectMergedTwice(under, first, commit);
    });
  });
}
