import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const ID_OF_NO_COMMIT = CommitIdSchema.parse("d".repeat(40));
const NOTHING_TO_COMPARE_FROM = { kind: "nothing-to-compare-from" };

async function moveTrunkAndReadHead(under: WorkspacesUnderTest, path: string): Promise<CommitId> {
  await under.moveTrunk(path, `${path}, written elsewhere\n`);
  return CommitIdSchema.parse(await under.trunk());
}

function entryFromElsewhere(commit: CommitId, path: string) {
  return { commit, title: `Change ${path} elsewhere`, paths: [path] };
}

export function describeComparingWithTrunk(name: string, make: MakeWorkspaces): void {
  describeWhatEntered(name, make);
  describeWhereItStarts(name, make);
  describePathsOfStream(name, make);
}

function describeWhatEntered(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked what entered the trunk since the work of a stream`, () => {
    it("says that nothing did while the trunk is where the work left it, the same when asked twice", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      const start = await under.trunk();
      const still = { kind: "compared", from: start, to: start, entries: [], pathsOfStream: [] };

      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(still);
      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(still);
    });

    it("says each entry in order, of the trunk as it is now, with its commit, its title and its paths", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      const from = await under.trunk();
      const files = { "model.txt": "a book\n", "endpoint.txt": "GET /books\n" };
      const entered = await sealed(under, second, files);
      await workspaces.integrate(project, second, entered);
      const readme = await moveTrunkAndReadHead(under, "README.md");
      const to = await moveTrunkAndReadHead(under, "new.txt");
      const compared = {
        kind: "compared",
        from,
        to,
        entries: [
          { commit: entered, title: "Do the step 1", paths: ["endpoint.txt", "model.txt"] },
          entryFromElsewhere(readme, "README.md"),
          entryFromElsewhere(to, "new.txt"),
        ],
        pathsOfStream: [],
      };

      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(compared);
      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(compared);
    });
  });
}

function describeWhereItStarts(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked from where the work of a stream is compared with the trunk`, () => {
    it("starts from the latest commit that is known, in whatever order they are given", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      const start = CommitIdSchema.parse(await under.trunk());
      const seen = await moveTrunkAndReadHead(under, "README.md");
      const to = await moveTrunkAndReadHead(under, "new.txt");
      const entries = [entryFromElsewhere(to, "new.txt")];
      const compared = { kind: "compared", from: seen, to, entries, pathsOfStream: [] };

      expect(await workspaces.compareWithTrunk(project, first, [start, seen])).toEqual(compared);
      expect(await workspaces.compareWithTrunk(project, first, [seen, start])).toEqual(compared);
      const again = { ...compared, from: to, entries: [] };
      expect(await workspaces.compareWithTrunk(project, first, [seen, to, start])).toEqual(again);
    });

    it("starts from the commit under the work when every known one is older, and brings back no entry before it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const planned = CommitIdSchema.parse(await under.trunk());
      const below = await moveTrunkAndReadHead(under, "README.md");
      await sealed(under, first, { "model.txt": "a book\n" });
      const to = await moveTrunkAndReadHead(under, "new.txt");

      expect(await workspaces.compareWithTrunk(project, first, [planned])).toEqual({
        kind: "compared",
        from: below,
        to,
        entries: [entryFromElsewhere(to, "new.txt")],
        pathsOfStream: ["model.txt"],
      });
    });

    it("starts from a known commit for a stream with no workspace, which changed nothing", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const from = CommitIdSchema.parse(await under.trunk());
      const to = await moveTrunkAndReadHead(under, "README.md");
      const entries = [entryFromElsewhere(to, "README.md")];
      const compared = { kind: "compared", from, to, entries, pathsOfStream: [] };

      expect(await workspaces.compareWithTrunk(project, first, [from])).toEqual(compared);
      expect(await workspaces.compareWithTrunk(project, first, [from])).toEqual(compared);
      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
    });

    it("has nothing to compare from with no known commit and no workspace", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, second);

      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(NOTHING_TO_COMPARE_FROM);
      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(NOTHING_TO_COMPARE_FROM);
    });

    it("has nothing to compare from when the trunk no longer holds the commit it would start from", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const start = CommitIdSchema.parse(await under.trunk());
      const gone = await moveTrunkAndReadHead(under, "README.md");
      expect(await workspaces.trunkHead(project)).toBe(gone);
      await under.moveTrunkBackTo(start);

      for (const known of [[gone], [ID_OF_NO_COMMIT], [gone, ID_OF_NO_COMMIT]]) {
        expect(await workspaces.compareWithTrunk(project, first, known)).toEqual(NOTHING_TO_COMPARE_FROM);
      }
    });

    it("passes over a known commit that the trunk no longer holds when it still holds the one under the work", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      const start = CommitIdSchema.parse(await under.trunk());
      const gone = await moveTrunkAndReadHead(under, "README.md");
      expect(await workspaces.trunkHead(project)).toBe(gone);
      await under.moveTrunkBackTo(start);
      expect(await workspaces.trunkHead(project)).toBe(start);
      const to = await moveTrunkAndReadHead(under, "new.txt");

      expect(await workspaces.compareWithTrunk(project, first, [gone])).toEqual({
        kind: "compared",
        from: start,
        to,
        entries: [entryFromElsewhere(to, "new.txt")],
        pathsOfStream: [],
      });
    });
  });
}

const PATHS_CHANGED = ["README.md", "model.txt", "notes/half-done.txt", "prices.txt", "undone.txt"];

async function changeInEveryWay(under: WorkspacesUnderTest): Promise<string> {
  await sealed(under, first, { "model.txt": "a book\n", "undone.txt": "for a while\n" }, 1);
  const { path } = await under.workspaces.reopen(under.project, first);
  await under.remove(path, "undone.txt");
  await under.workspaces.seal(under.project, first, labelOf(2));
  await under.write(path, "README.md", "A shop, half described.\n");
  await under.remove(path, "prices.txt");
  await under.write(path, "notes/half-done.txt", "left by a run\n");
  return path;
}

function describePathsOfStream(name: string, make: MakeWorkspaces): void {
  describe(`${name}, asked which paths a stream changed while it is compared with the trunk`, () => {
    it("says those of its commits, those loose in its folder and those that git does not track, and leaves them all", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const path = await changeInEveryWay(under);
      const head = await workspaces.streamHead(project, first);
      const to = await moveTrunkAndReadHead(under, "new.txt");

      for (const known of [[], [to], []]) {
        const compared = await workspaces.compareWithTrunk(project, first, known);
        expect(compared).toMatchObject({ kind: "compared", to, pathsOfStream: PATHS_CHANGED });
      }
      expect(await workspaces.streamHead(project, first)).toBe(head);
      expect(await under.trunk()).toBe(to);
      expect(await under.read(path, "README.md")).toBe("A shop, half described.\n");
      expect(await under.read(path, "prices.txt")).toBeUndefined();
      expect(await under.read(path, "notes/half-done.txt")).toBe("left by a run\n");
      expect(await under.read(path, "new.txt")).toBeUndefined();
    });

    it("says the same of a folder that was shelved, and does not bring it back", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const path = await changeInEveryWay(under);
      const before = await workspaces.compareWithTrunk(project, first, []);
      await workspaces.shelve(project, first);

      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(before);
      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual(before);
      expect(before).toMatchObject({ kind: "compared", pathsOfStream: PATHS_CHANGED });
      expect(await under.read(path, "model.txt")).toBeUndefined();
      await workspaces.reopen(project, first);
      expect(await under.read(path, "notes/half-done.txt")).toBe("left by a run\n");
    });

    it("says those of work that was put on top of the trunk again and is not sealed yet", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" });
      const to = await moveTrunkAndReadHead(under, "README.md");
      expect(await workspaces.trunkHead(project)).toBe(to);
      await workspaces.replant(project, first);

      expect(await workspaces.compareWithTrunk(project, first, [])).toEqual({
        kind: "compared",
        from: to,
        to,
        entries: [],
        pathsOfStream: ["model.txt"],
      });
    });
  });
}
