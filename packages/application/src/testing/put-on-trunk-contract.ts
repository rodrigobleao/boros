import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeEntryOfBatch } from "./entry-of-batch-contract.ts";
import { describeJoiningClashes } from "./joined-clash-contract.ts";
import { describePuttingOwnCommits } from "./own-commits-contract.ts";
import { describeStreamsOnOtherStreams } from "./stream-on-another-contract.ts";
import { describePuttingWorkOnTrunk } from "./work-on-trunk-contract.ts";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const FILES_READ = ["README.md", "prices.txt", "model.txt", "endpoint.txt", "loose.txt"];

async function askTwiceToPutOnTrunk(under: WorkspacesUnderTest, stream: StreamId, verified: CommitId) {
  const trunk = await under.trunk();
  const offered = await under.offered(stream);
  const outcome = await under.workspaces.putOnTopOfTrunk(under.project, stream, verified);
  const placed = await readPlaceOfStream(under, stream);

  expect(await under.workspaces.putOnTopOfTrunk(under.project, stream, verified)).toStrictEqual(outcome);
  expect(await readPlaceOfStream(under, stream)).toEqual(placed);
  expect(await under.trunk()).toBe(trunk);
  expect(await under.offered(stream)).toBe(offered);
  return outcome;
}

async function readPlaceOfStream(under: WorkspacesUnderTest, stream: StreamId) {
  const { path } = await under.workspaces.locate(under.project, stream);
  const texts: Record<string, string | undefined> = {};
  for (const file of FILES_READ) texts[file] = await under.read(path, file);
  return { path, head: await under.workspaces.streamHead(under.project, stream), texts };
}

export function describePuttingOnTrunk(name: string, make: MakeWorkspaces): void {
  describePuttingWorkOnTrunk(name, make);
  describe(`${name}, putting a stream on top of the trunk without entering it`, () => {
    it("says that the verified commit is on top already when the trunk did not move, and changes nothing", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      await under.workspaces.offer(under.project, first, verified);
      const before = await readPlaceOfStream(under, first);

      expect(await askTwiceToPutOnTrunk(under, first, verified)).toStrictEqual({ kind: "on_top" });
      expect(await readPlaceOfStream(under, first)).toEqual(before);
      expect(before.head).toBe(verified);
      expect(await under.offered(first)).toBe(verified);
    });

    it("puts it on a trunk that another stream moved here, and names the new head and the trunk commit under it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const verified = await sealed(under, second, { "endpoint.txt": "GET /books\n" });
      const entered = await sealed(under, first, { "model.txt": "a book\n" });
      expect(await workspaces.integrate(project, first, entered)).toEqual({
        kind: "merged",
        commit: entered,
      });

      const outcome = await askTwiceToPutOnTrunk(under, second, verified);
      const { head, texts } = await readPlaceOfStream(under, second);
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: entered });
      expect(head).not.toBe(verified);
      expect(texts).toMatchObject({ "endpoint.txt": "GET /books\n", "model.txt": "a book\n" });
      expect((await workspaces.changes(project, second, head)).paths).toEqual(["endpoint.txt"]);
    });

    it("puts it on a trunk that moved at the remote, where the new head is on top and may then enter", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      await workspaces.offer(project, first, verified);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const trunk = await under.trunk();

      const outcome = await askTwiceToPutOnTrunk(under, first, verified);
      const { head, texts } = await readPlaceOfStream(under, first);
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
      expect(texts).toMatchObject({ "README.md": "A shop, with maps.\n", "model.txt": "a book\n" });
      expect(await under.offered(first)).toBe(verified);

      expect(await askTwiceToPutOnTrunk(under, first, head)).toStrictEqual({ kind: "on_top" });
      expect(await workspaces.integrate(project, first, head)).toEqual({ kind: "merged", commit: head });
      expect(await under.trunk()).toBe(head);
    });

    it("never takes the head that it made for the verified commit, also once the trunk moved on", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const made = await askTwiceToPutOnTrunk(under, first, verified);
      await under.moveTrunk("prices.txt", "12\n");
      const { head } = await readPlaceOfStream(under, first);

      expect(await askTwiceToPutOnTrunk(under, first, verified)).toStrictEqual(made);
      expect(await workspaces.integrate(project, first, verified)).toStrictEqual(made);
      expect(await askTwiceToPutOnTrunk(under, first, head)).toStrictEqual({
        kind: "rebased",
        head: await workspaces.streamHead(project, first),
        onto: await under.trunk(),
      });
      expect(await workspaces.streamHead(project, first)).not.toBe(head);
    });

    it("answers a clash with the count and the names that entering gives, and leaves the stream as it was", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const files = { "prices.txt": "8\n", "README.md": "Books.\n", "model.txt": "a book\n" };
      const verified = await sealed(under, first, files);
      const before = await readPlaceOfStream(under, first);
      await under.moveTrunk("prices.txt", "12\n");
      await under.moveTrunk("README.md", "Maps.\n");

      const outcome = await askTwiceToPutOnTrunk(under, first, verified);
      const clashing = { count: 2, paths: ["README.md", "prices.txt"] };
      expect(outcome).toStrictEqual({ kind: "conflict", clashing });
      expect(await readPlaceOfStream(under, first)).toEqual(before);
      expect(await workspaces.integrate(project, first, verified)).toStrictEqual(outcome);
    });

    it("answers where a branch is that something else moved, on no trunk commit, whether the trunk moved or not", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const head = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      const before = await readPlaceOfStream(under, first);

      expect(await askTwiceToPutOnTrunk(under, first, verified)).toStrictEqual({ kind: "rebased", head });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await askTwiceToPutOnTrunk(under, first, verified)).toStrictEqual({ kind: "rebased", head });
      expect(await readPlaceOfStream(under, first)).toEqual(before);
    });
  });

  describeStreamsInTheTrunkAlready(name, make);
  describeFoldersOfStreamsPutThere(name, make);
  describePuttingOwnCommits(name, make);
  describeJoiningClashes(name, make);
  describeEntryOfBatch(name, make);
  describeStreamsOnOtherStreams(name, make);
}

function describeStreamsInTheTrunkAlready(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting a stream on a trunk that already holds it`, () => {
    it("says so, and keeps its workspace and what it offered to the checks, until the stream enters", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      await workspaces.offer(project, first, verified);
      const before = await readPlaceOfStream(under, first);
      await under.moveTrunkBackTo(verified);

      const outcome = await askTwiceToPutOnTrunk(under, first, verified);
      expect(outcome).toStrictEqual({ kind: "in_trunk", commit: verified });
      expect(await readPlaceOfStream(under, first)).toEqual(before);
      expect(await under.offered(first)).toBe(verified);
      expect(await workspaces.integrate(project, first, verified)).toEqual({
        kind: "merged",
        commit: verified,
      });
    });

    it("names the commit of the branch, which may be another than the verified one", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const head = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      await under.workspaces.offer(under.project, first, head);
      await under.moveTrunkBackTo(head);

      const outcome = await askTwiceToPutOnTrunk(under, first, verified);
      expect(outcome).toStrictEqual({ kind: "in_trunk", commit: head });
    });

    it("says so of a stream that changed nothing when the trunk moved on, and leaves its branch behind", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, {});
      const before = await readPlaceOfStream(under, first);
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      const outcome = await askTwiceToPutOnTrunk(under, first, verified);
      expect(outcome).toStrictEqual({ kind: "in_trunk", commit: verified });
      expect(await readPlaceOfStream(under, first)).toEqual(before);
      expect(await under.workspaces.integrate(under.project, first, verified)).toEqual({
        kind: "merged",
        commit: verified,
      });
    });

    it("says so of a stream that entered and gave its workspace back, and fails for one whose workspace was lost", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      const lost = await sealed(under, second, { "endpoint.txt": "GET /books\n" });
      await workspaces.integrate(project, first, verified);
      await workspaces.discard(project, second);

      for (const _time of ["first", "second"]) {
        const outcome = await workspaces.putOnTopOfTrunk(project, first, verified);
        expect(outcome).toStrictEqual({ kind: "in_trunk", commit: verified });
        await expect(workspaces.putOnTopOfTrunk(project, second, lost)).rejects.toThrow(
          "The workspace of the stream stream-2 is missing.",
        );
      }
      expect(await under.trunk()).toBe(verified);
      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
    });
  });
}

function describeFoldersOfStreamsPutThere(name: string, make: MakeWorkspaces): void {
  describe(`${name}, leaving the folder of a stream that was put on top of the trunk`, () => {
    it("with the files of the commit of its branch and none that no commit holds, whether it moved or not", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      const { path, texts } = await readPlaceOfStream(under, first);
      await under.write(path, "loose.txt", "left by a gate\n");
      await under.write(path, "model.txt", "changed by a gate\n");

      expect(await askTwiceToPutOnTrunk(under, first, verified)).toStrictEqual({ kind: "on_top" });
      expect((await readPlaceOfStream(under, first)).texts).toEqual(texts);
      await under.write(path, "loose.txt", "left by a gate\n");
      await under.moveTrunk("prices.txt", "12\n");
      expect(await askTwiceToPutOnTrunk(under, first, verified)).toMatchObject({ kind: "rebased" });
      expect((await readPlaceOfStream(under, first)).texts).toEqual({ ...texts, "prices.txt": "12\n" });
    });

    it("back in its place when the stream was shelved", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await under.workspaces.locate(under.project, first);
      await under.workspaces.shelve(under.project, first);
      expect(await under.read(path, "model.txt")).toBeUndefined();

      const outcome = await under.workspaces.putOnTopOfTrunk(under.project, first, verified);
      expect(outcome).toStrictEqual({ kind: "on_top" });
      expect(await under.read(path, "model.txt")).toBe("a book\n");
    });
  });
}
