import { describe, expect, it } from "vitest";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const CLASH_OF_PRICES = { kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } };

/**
 * The second stream lowers the price and adds a note, and other work raises the price in the trunk
 * first: the trunk refuses the stream. Answers the commit that it refused.
 */
export async function clashing(under: WorkspacesUnderTest) {
  const lowered = await sealed(under, second, { "prices.txt": "8\n", "notes.txt": "cheaper\n" });
  await under.moveTrunk("prices.txt", "12\n");
  await under.moveTrunk("README.md", "A shop, with maps.\n");
  expect(await under.workspaces.integrate(under.project, second, lowered)).toEqual(CLASH_OF_PRICES);
  return lowered;
}

/** The half of the contract of the workspaces that is about the trunk: what a stream changed, and its way in. */
export function describeTheWayIntoTheTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, saying what a stream changed`, () => {
    it("names the files that its commit changed since it left the trunk, the lines, and the files that lost any", async () => {
      const under = await make(STARTING_FILES);
      const files = { "model.txt": "a book\nanother book\n", "prices.txt": "12\n" };
      const commit = await sealed(under, first, files);
      const change = { paths: ["model.txt", "prices.txt"], lines: 4, tookFrom: ["prices.txt"] };

      expect(await under.workspaces.changes(under.project, first, commit)).toEqual(change);
      // What the trunk did since is not what the stream changed.
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await under.workspaces.changes(under.project, first, commit)).toEqual(change);
    });

    it("counts the lines of a file that holds a NUL byte as those of any other: new, changed, grown or removed", async () => {
      const under = await make({
        "changed.bin": "10\u0000\n20\n30\n",
        "grown.bin": "1\u0000\n",
        "removed.bin": "a\u0000\nb\nc",
      });
      const { workspaces, project } = under;
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "changed.bin", "10\u0000\n25\n30\n40\n");
      await under.write(path, "grown.bin", "1\u0000\n2\n");
      await under.write(path, "new.bin", "a\nb\u0000\n");
      await under.remove(path, "removed.bin");
      const commit = await workspaces.seal(project, first, labelOf(1));

      expect(await workspaces.changes(project, first, commit)).toEqual({
        paths: ["changed.bin", "grown.bin", "new.bin", "removed.bin"],
        lines: 9,
        tookFrom: ["changed.bin", "removed.bin"],
      });
    });
  });

  describe(`${name}, taking a stream into the trunk`, () => {
    it("moves the trunk to the verified commit, and answers the same when asked again", async () => {
      const under = await make(STARTING_FILES);
      const commit = await sealed(under, first, { "model.txt": "a book\n" });

      expect(await under.workspaces.integrate(under.project, first, commit)).toEqual({
        kind: "merged",
        commit,
      });
      expect(await under.trunk()).toBe(commit);
      expect(await under.workspaces.integrate(under.project, first, commit)).toEqual({
        kind: "merged",
        commit,
      });
      expect(await under.trunk()).toBe(commit);
    });

    it("gives the workspace of the stream back once it is in the trunk: the stream never works again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await workspaces.locate(project, first);
      await workspaces.integrate(project, first, commit);

      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
      expect(await under.read(path, "model.txt")).toBeUndefined();
      // A stream of that name that starts later starts from the trunk, which holds that work now.
      const later = await workspaces.prepare(project, first);
      expect(await under.read(later.path, "model.txt")).toBe("a book\n");
    });

    it("answers where the stream is when that is not the verified commit, and leaves the trunk alone", async () => {
      const under = await make(STARTING_FILES);
      const before = await under.trunk();
      const verified = await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const head = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);

      expect(await under.workspaces.integrate(under.project, first, verified)).toEqual({
        kind: "rebased",
        head,
      });
      expect(await under.trunk()).toBe(before);
      expect(await under.workspaces.integrate(under.project, first, head)).toEqual({
        kind: "merged",
        commit: head,
      });
    });

    it("puts a stream that the trunk left behind on top of it, and takes it in only as it is then", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commit = await sealed(under, first, { "model.txt": "a book\n" });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const moved = await under.trunk();

      const outcome = await workspaces.integrate(project, first, commit);
      if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);
      expect(outcome.head).not.toBe(commit);
      expect(await under.trunk()).toBe(moved);
      const { path } = await workspaces.locate(project, first);
      expect(await under.read(path, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.read(path, "model.txt")).toBe("a book\n");
      expect((await workspaces.changes(project, first, outcome.head)).paths).toEqual(["model.txt"]);

      expect(await workspaces.integrate(project, first, outcome.head)).toEqual({
        kind: "merged",
        commit: outcome.head,
      });
      expect(await under.trunk()).toBe(outcome.head);
    });

    it("answers a conflict when the trunk changed the same lines first, as often as it is asked, and changes nothing", async () => {
      const under = await make(STARTING_FILES);
      const lowered = await clashing(under);
      const moved = await under.trunk();

      expect(await under.workspaces.integrate(under.project, second, lowered)).toEqual(CLASH_OF_PRICES);
      expect(await under.trunk()).toBe(moved);
      const { path } = await under.workspaces.locate(under.project, second);
      expect(await under.read(path, "prices.txt")).toBe("8\n");
    });
  });

  describe(`${name}, replanting a stream that the trunk refused`, () => {
    it("puts its work on top of the trunk with both versions of the lines that clash, and reports the marks until they are settled", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await clashing(under);
      const replanted = await workspaces.replant(project, second);
      const { path } = replanted;

      expect(replanted).toEqual(await workspaces.locate(project, second));
      expect(await under.read(path, "notes.txt")).toBe("cheaper\n");
      expect(await under.read(path, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.read(path, "prices.txt")).toMatch(/^<{7} [^\n]*\n12\n={7}\n8\n>{7} [^\n]*\n$/);
      expect(await workspaces.marksLeft(project, second)).toEqual([
        { path: "prices.txt", line: 1, text: expect.stringMatching(/^<{7} /) },
        { path: "prices.txt", line: 5, text: expect.stringMatching(/^>{7} /) },
      ]);

      // Only the files that clashed are read: another one may hold such lines on purpose.
      await under.write(path, "notes.txt", "<<<<<<< how a clash looks\n");
      await under.write(path, "prices.txt", "9\n");
      expect(await workspaces.marksLeft(project, second)).toEqual([]);
    });

    it("leaves the whole work of the stream to be sealed as one step, which the trunk then takes", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await clashing(under);
      const { path } = await workspaces.replant(project, second);
      await under.write(path, "prices.txt", "9\n");
      const settled = await workspaces.seal(project, second, labelOf(2));

      expect(await workspaces.changes(project, second, settled)).toEqual({
        paths: ["notes.txt", "prices.txt"],
        lines: 3,
        tookFrom: ["prices.txt"],
      });
      expect(await workspaces.integrate(project, second, settled)).toEqual({
        kind: "merged",
        commit: settled,
      });
      expect(await under.trunk()).toBe(settled);
    });

    it("is done again from the same work when it is asked again, whatever was settled since", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await clashing(under);
      const { path } = await workspaces.replant(project, second);
      const marks = await workspaces.marksLeft(project, second);
      await under.write(path, "prices.txt", "9\n");
      await under.write(path, "notes.txt", "changed by the run that was cut short\n");

      expect(await workspaces.replant(project, second)).toEqual({ stream: second, path });
      expect(await workspaces.marksLeft(project, second)).toEqual(marks);
      expect(marks).toHaveLength(2);
      expect(await under.read(path, "notes.txt")).toBe("cheaper\n");
    });

    it("reports no marks for a stream that was not replanted, nor once its workspace is made ready for another step", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "prices.txt", "<<<<<<< how a clash looks\n");
      expect(await workspaces.marksLeft(project, first)).toEqual([]);

      await clashing(under);
      await workspaces.replant(project, second);
      const again = await workspaces.prepare(project, second);
      await under.write(again.path, "prices.txt", "<<<<<<< how a clash looks\n");
      expect(await workspaces.marksLeft(project, second)).toEqual([]);
    });
  });

  describe(`${name}, replanting a stream with no commit of its own`, () => {
    it("leaves it at the trunk as it is now, with nothing loose and no file marked", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = await sealed(under, first, {});
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "prices.txt", "8\n");
      await under.write(path, "scratch.txt", "left by a run\n");
      await under.moveTrunk("prices.txt", "12\n");
      await under.moveTrunk("maps.txt", "a map\n");
      const moved = await workspaces.trunkHead(project);
      expect(moved).not.toBe(start);

      expect(await workspaces.replant(project, first)).toEqual({ stream: first, path });
      expect(await workspaces.locate(project, first)).toEqual({ stream: first, path });
      expect(await under.read(path, "prices.txt")).toBe("12\n");
      expect(await under.read(path, "maps.txt")).toBe("a map\n");
      expect(await under.read(path, "scratch.txt")).toBeUndefined();
      expect(await workspaces.marksLeft(project, first)).toEqual([]);
      expect(await workspaces.trunkCommitUnder(project, first)).toBe(moved);
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      expect(await workspaces.changes(project, first, commit)).toEqual({ paths: [], lines: 0, tookFrom: [] });
      expect(await under.trunk()).toBe(moved);
    });

    it("leaves it at the trunk of that moment when it is asked again, whether the trunk moved in between or not", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      for (const maps of ["a map\n", "a better map\n"]) {
        await under.moveTrunk("maps.txt", maps);
        const trunk = await workspaces.trunkHead(project);
        for (const _time of ["first", "second"]) {
          await under.write(path, "scratch.txt", "left by a run that was cut short\n");

          expect(await workspaces.replant(project, first)).toEqual({ stream: first, path });
          expect(await under.read(path, "maps.txt")).toBe(maps);
          expect(await under.read(path, "scratch.txt")).toBeUndefined();
          expect(await workspaces.marksLeft(project, first)).toEqual([]);
          expect(await workspaces.trunkCommitUnder(project, first)).toBe(trunk);
        }
      }
    });

    it("seals what a run then writes as the work of the stream, which the trunk takes", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, {});
      await under.moveTrunk("maps.txt", "a map\n");
      await workspaces.trunkHead(project);
      const { path } = await workspaces.replant(project, first);
      await under.write(path, "model.txt", "a book\n");
      const commit = await workspaces.seal(project, first, { ...labelOf(2), step: 0 });

      expect((await workspaces.changes(project, first, commit)).paths).toEqual(["model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["model.txt"]);
      expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
      expect(await workspaces.trunkFile(project, "maps.txt")).toBe("a map\n");
      expect(await workspaces.trunkFile(project, "model.txt")).toBe("a book\n");
    });

    it("enters the trunk as a stream that changed nothing does, when nothing is written after it either", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, {});
      await under.moveTrunk("maps.txt", "a map\n");
      const moved = await workspaces.trunkHead(project);
      await workspaces.replant(project, first);
      const commit = await workspaces.seal(project, first, { ...labelOf(2), step: 0 });

      expect(commit).toBe(moved);
      expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
      expect(await under.trunk()).toBe(moved);
    });
  });
}
