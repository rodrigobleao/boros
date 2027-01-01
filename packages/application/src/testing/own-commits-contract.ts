import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeOwnChangeToldToGates } from "./own-change-contract.ts";
import {
  askTwiceToPutOwnCommits,
  filesOfStream,
  ON_TRUNK,
  onCommit,
  readStreamWithFiles,
  sealTwoStreams,
} from "./own-commits.ts";
import { describeTakingBackToOwnCommits } from "./taken-back-contract.ts";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  third,
} from "./workspaces-under-test.ts";

const COMMIT_NOBODY_MADE = CommitIdSchema.parse("f".repeat(40));
const OF_FIRST = { "model.txt": "a book\n" };
const OF_SECOND = { "endpoint.txt": "GET /books\n", "notes.txt": "one\n" };

export function describePuttingOwnCommits(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting the own commits of a stream on another stream`, () => {
    it("puts them on the head of the other, which stays where it is, and names the new head and the commit under it", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const before = await readStreamWithFiles(under, first);

      const { outcome, head, files } = await askTwiceToPutOwnCommits(
        under,
        second,
        verified,
        onCommit(other),
      );
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: other });
      expect(head).not.toBe(verified);
      expect(files).toEqual(filesOfStream({ ...OF_FIRST, ...OF_SECOND }));
      expect(await readStreamWithFiles(under, first)).toEqual(before);
      expect(await under.workspaces.pathsChangedBySeal(under.project, second, 1)).toEqual(["endpoint.txt"]);
      expect(await under.workspaces.pathsChangedBySeal(under.project, second, 2)).toEqual(["notes.txt"]);
    });

    it("says that the verified head is there already, and changes nothing", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const { head } = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));

      const again = await askTwiceToPutOwnCommits(under, second, head, onCommit(other));
      expect(again.outcome).toStrictEqual({ kind: "on_top" });
      expect(again.head).toBe(head);
    });

    it("carries nothing of the stream that was under it when it is put on a third one", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const placed = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      await under.workspaces.discard(under.project, first);

      const moved = await askTwiceToPutOwnCommits(under, second, placed.head, onCommit(last));
      expect(moved.outcome).toStrictEqual({ kind: "rebased", head: moved.head, onto: last });
      expect(moved.files).toEqual(filesOfStream({ "prices.txt": "12\n", ...OF_SECOND }));
      const asBefore = await askTwiceToPutOwnCommits(under, second, verified, onCommit(last));
      expect(asBefore.outcome).toStrictEqual(moved.outcome);
    });

    it("gives the same commit for the same place, also after it was elsewhere or taken back in between", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const { head } = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      const elsewhere = await askTwiceToPutOwnCommits(under, second, head, onCommit(last));

      const back = await askTwiceToPutOwnCommits(under, second, head, onCommit(other));
      expect(back).toMatchObject({ outcome: { kind: "on_top" }, head });
      await under.workspaces.takeBackToOwnCommits(under.project, second);
      const again = await askTwiceToPutOwnCommits(under, second, elsewhere.head, onCommit(other));
      expect(again.outcome).toStrictEqual({ kind: "rebased", head, onto: other });
      await under.workspaces.takeBackToOwnCommits(under.project, second);
      const same = await askTwiceToPutOwnCommits(under, second, head, onCommit(other));
      expect(same).toMatchObject({ outcome: { kind: "on_top" }, head });
    });

    it("moves a whole line of streams, each on the one before it", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const middle = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      const top = await askTwiceToPutOwnCommits(under, third, last, onCommit(middle.head));
      const everything = { ...OF_FIRST, ...OF_SECOND, "prices.txt": "12\n" };
      expect(top.files).toEqual(filesOfStream(everything));

      const alone = await askTwiceToPutOwnCommits(under, third, top.head, onCommit(other));
      expect(alone.files).toEqual(filesOfStream({ ...OF_FIRST, "prices.txt": "12\n" }));
    });

    it("answers a clash with the count and the names, and leaves the stream on the one it was on", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const clashing = await sealed(under, third, { "notes.txt": "two\n", "endpoint.txt": "GET /maps\n" });
      const before = await readStreamWithFiles(under, second);
      const conflict = { kind: "conflict", clashing: { count: 2, paths: ["endpoint.txt", "notes.txt"] } };

      const fromOwn = await askTwiceToPutOwnCommits(under, second, verified, onCommit(clashing));
      expect(fromOwn).toEqual({ outcome: conflict, ...before });
      const placed = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      const fromOther = await askTwiceToPutOwnCommits(under, second, placed.head, onCommit(clashing));
      expect(fromOther).toEqual({ ...placed, outcome: conflict });
      expect(await under.workspaces.takeBackToOwnCommits(under.project, second)).toBe(verified);
    });
  });

  describeOwnCommitsInDoubt(name, make);
  describeOwnCommitsOnTrunk(name, make);
  describeTakingBackToOwnCommits(name, make);
  describeOwnChangeToldToGates(name, make);
}

function describeOwnCommitsInDoubt(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked to put commits elsewhere that may not be those of the stream`, () => {
    it("names no commit under a branch that something else moved since it was verified", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      await sealed(under, second, { "prices.txt": "12\n" }, 3);

      const { outcome, head, files } = await askTwiceToPutOwnCommits(
        under,
        second,
        verified,
        onCommit(other),
      );
      expect(outcome).toStrictEqual({ kind: "rebased", head });
      expect(files).toEqual(filesOfStream({ ...OF_FIRST, ...OF_SECOND, "prices.txt": "12\n" }));
    });

    it("refuses both orders for a commit that was added on top of another stream, and leaves the branch there", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      const added = await sealed(under, second, { "prices.txt": "12\n" }, 3);
      const before = await readStreamWithFiles(under, second);
      const refusal = `is at ${added}, which boros did not make, on top of the commit ${other} of another stream that is not in the trunk.`;

      for (const _time of ["first", "second"]) {
        await expect(workspaces.putOwnCommitsOnTopOf(project, second, added, ON_TRUNK)).rejects.toThrow(
          refusal,
        );
        await expect(workspaces.takeBackToOwnCommits(project, second)).rejects.toThrow(refusal);
      }
      expect(await readStreamWithFiles(under, second)).toEqual(before);
    });

    it("fails for a place that is no commit, and for a stream with no workspace", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const before = await readStreamWithFiles(under, second);

      const nowhere = onCommit(COMMIT_NOBODY_MADE);
      await expect(workspaces.putOwnCommitsOnTopOf(project, second, verified, nowhere)).rejects.toThrow(
        COMMIT_NOBODY_MADE,
      );
      expect(await readStreamWithFiles(under, second)).toEqual(before);
      const missing = "The workspace of the stream stream-3 is missing.";
      await expect(
        workspaces.putOwnCommitsOnTopOf(project, third, verified, onCommit(other)),
      ).rejects.toThrow(missing);
      await expect(workspaces.takeBackToOwnCommits(project, third)).rejects.toThrow(missing);
    });
  });
}

function describeOwnCommitsOnTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting the own commits of a stream on the trunk`, () => {
    it("puts a stream that was on another on a trunk that did not move, with its own commits alone, and lets it enter so", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const trunk = await under.trunk();
      const placed = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));

      const { outcome, head, files } = await askTwiceToPutOwnCommits(under, second, placed.head, ON_TRUNK);
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
      expect(files).toEqual(filesOfStream(OF_SECOND));
      expect(await workspaces.integrate(project, second, head)).toEqual({ kind: "merged", commit: head });
      expect(await workspaces.trunkFile(project, "model.txt")).toBeUndefined();
      expect(await workspaces.trunkFile(project, "notes.txt")).toBe("one\n");
    });

    it("puts a stream on a trunk that moved, as the order for the trunk alone does", async () => {
      const under = await make(STARTING_FILES);
      const { verified } = await sealTwoStreams(under);
      await under.moveTrunk("README.md", "A shop, with maps.\n");

      const { outcome, head, files } = await askTwiceToPutOwnCommits(under, second, verified, ON_TRUNK);
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: await under.trunk() });
      expect(files).toEqual(filesOfStream({ ...OF_SECOND, "README.md": "A shop, with maps.\n" }));
      expect(await under.workspaces.putOnTopOfTrunk(under.project, second, verified)).toMatchObject({ head });
    });

    it("leaves an ordinary stream, whose later commits go along when it is put on another again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const placed = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      const { head } = await askTwiceToPutOwnCommits(under, second, placed.head, ON_TRUNK);
      const { path } = await readStreamWithFiles(under, second);
      await under.write(path, "prices.txt", "12\n");
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(head);
      expect(await under.read(path, "prices.txt")).toBe("12\n");

      const later = await workspaces.seal(project, second, labelOf(3));
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(later);
      const inDoubt = await askTwiceToPutOwnCommits(under, second, placed.head, onCommit(other));
      expect(inDoubt.outcome).toStrictEqual({ kind: "rebased", head: inDoubt.head });
      const again = await askTwiceToPutOwnCommits(under, second, later, onCommit(other));
      expect(again.outcome).toStrictEqual({ kind: "rebased", head: again.head, onto: other });
      expect(again.files).toEqual(filesOfStream({ ...OF_FIRST, ...OF_SECOND, "prices.txt": "12\n" }));
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(later);
    });

    it("leaves an ordinary stream when the place is a commit that the trunk holds by then", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const placed = await askTwiceToPutOwnCommits(under, second, verified, onCommit(last));
      await workspaces.integrate(project, first, other);

      const { outcome, head } = await askTwiceToPutOwnCommits(under, second, placed.head, onCommit(other));
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: other });
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(head);
      expect(await workspaces.integrate(project, second, head)).toEqual({ kind: "merged", commit: head });
    });

    it("says so of a stream that the trunk holds, whatever the place, and changes nothing", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      await workspaces.integrate(project, first, other);
      const empty = await sealed(under, third, {});
      const before = await readStreamWithFiles(under, third);

      for (const place of [ON_TRUNK, onCommit(verified)]) {
        const { outcome } = await askTwiceToPutOwnCommits(under, third, empty, place);
        expect(outcome).toStrictEqual({ kind: "in_trunk", commit: empty });
        expect(await workspaces.putOwnCommitsOnTopOf(project, first, other, place)).toStrictEqual({
          kind: "in_trunk",
          commit: other,
        });
      }
      expect(await readStreamWithFiles(under, third)).toEqual(before);
    });
  });
}
