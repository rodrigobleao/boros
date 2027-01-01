import { describe, expect, it } from "vitest";
import {
  askTwiceToPutOwnCommits,
  filesOfStream,
  onCommit,
  readStreamWithFiles,
  sealTwoStreams,
} from "./own-commits.ts";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  third,
} from "./workspaces-under-test.ts";

export function describeTakingBackToOwnCommits(name: string, make: MakeWorkspaces): void {
  describe(`${name}, taking a stream back to the commit it had before it was put on another`, () => {
    it("gives it that commit and the files of it, with nothing that was left loose, and the same when asked again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const before = await readStreamWithFiles(under, second);
      await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      await under.write(before.path, "loose.txt", "left by a gate\n");

      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(verified);
      expect(await readStreamWithFiles(under, second)).toEqual(before);
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(verified);
      expect(await readStreamWithFiles(under, second)).toEqual(before);
    });

    it("goes back past every stream that it was put on, and brings a shelved folder back", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const before = await readStreamWithFiles(under, second);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const { head } = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      await askTwiceToPutOwnCommits(under, second, head, onCommit(last));
      await workspaces.shelve(project, second);

      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(verified);
      expect(await readStreamWithFiles(under, second)).toEqual(before);
    });

    it("changes nothing for a stream that was never put on another, nor for one that was taken back, loose work and all", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const { path } = await readStreamWithFiles(under, second);
      await under.write(path, "loose.txt", "half done\n");
      const loose = await readStreamWithFiles(under, second);

      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(verified);
      expect(await readStreamWithFiles(under, second)).toEqual(loose);
      await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      await workspaces.takeBackToOwnCommits(project, second);
      await under.write(path, "loose.txt", "half done\n");
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(verified);
      expect(await readStreamWithFiles(under, second)).toEqual(loose);
    });

    it("changes nothing once what is under the stream is in the trunk, and goes back to there from a later place", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const { head, path } = await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      await workspaces.integrate(project, first, other);
      await under.write(path, "loose.txt", "half done\n");
      const entered = await readStreamWithFiles(under, second);

      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(head);
      expect(await readStreamWithFiles(under, second)).toEqual(entered);
      const moved = await askTwiceToPutOwnCommits(under, second, head, onCommit(last));
      expect(moved.outcome).toStrictEqual({ kind: "rebased", head: moved.head, onto: last });
      const ofSecond = { "endpoint.txt": "GET /books\n", "notes.txt": "one\n" };
      expect(moved.files).toEqual(filesOfStream({ ...ofSecond, "prices.txt": "12\n" }));
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(head);
      expect((await readStreamWithFiles(under, second)).files).toEqual(
        filesOfStream({ ...ofSecond, "model.txt": "a book\n" }),
      );
    });

    it("leaves it to enter the trunk with nothing of the other, which was refused", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      await askTwiceToPutOwnCommits(under, second, verified, onCommit(other));
      await workspaces.takeBackToOwnCommits(project, second);

      const merged = { kind: "merged", commit: verified };
      expect(await workspaces.integrate(project, second, verified)).toEqual(merged);
      expect(await workspaces.trunkFile(project, "model.txt")).toBeUndefined();
    });
  });
}
