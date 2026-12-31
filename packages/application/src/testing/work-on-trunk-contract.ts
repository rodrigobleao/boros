import { CommitIdSchema } from "@boros/kernel";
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

type FilesOfOneSeal = Readonly<Record<string, string>>;

const HOLDS_12_AND_8 = /^<{7} [^\n]*\n12\n={7}\n8\n>{7} [^\n]*\n$/;

async function sealStepsAndLeaveLoose(
  under: WorkspacesUnderTest,
  { steps, loose = {} }: { readonly steps: readonly FilesOfOneSeal[]; readonly loose?: FilesOfOneSeal },
): Promise<string> {
  const { workspaces, project } = under;
  for (const [index, files] of steps.entries()) await sealed(under, first, files, index + 1);
  const { path } = await workspaces.reopen(project, first);
  for (const [file, content] of Object.entries(loose)) await under.write(path, file, content);
  return path;
}

async function pathsWithMarks({ workspaces, project }: WorkspacesUnderTest): Promise<string[]> {
  return [...new Set((await workspaces.marksLeft(project, first)).map((mark) => mark.path))];
}

export function describePuttingWorkOnTrunk(name: string, make: MakeWorkspaces): void {
  describeStepsAndLooseWork(name, make);
  describeClashes(name, make);
  describeWorkWithNothingToMove(name, make);
}

function describeStepsAndLooseWork(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting all the work of a stream on top of the trunk as it is now`, () => {
    it("keeps one commit for each sealed step, with its message, and leaves loose what was loose", async () => {
      const under = await make({ ...STARTING_FILES, "old.txt": "to go\n" });
      const { workspaces, project } = under;
      const path = await sealStepsAndLeaveLoose(under, {
        steps: [{ "model.txt": "a book\n" }, { "endpoint.txt": "GET /books\n" }],
        loose: { "README.md": "A shop, half described.\n", "notes/new.txt": "left by a run\n" },
      });
      await under.remove(path, "old.txt");
      const message = await under.messageOfLastSeal(first);
      await under.moveTrunk("prices.txt", "12\n");
      const trunk = CommitIdSchema.parse(await under.trunk());

      expect(await workspaces.putOnTrunk(project, first)).toEqual({ stream: first, path });
      const head = await workspaces.streamHead(project, first);
      expect(await workspaces.putOnTrunk(project, first)).toEqual({ stream: first, path });
      expect(await workspaces.streamHead(project, first)).toBe(head);

      expect(await workspaces.trunkCommitUnder(project, first)).toBe(trunk);
      expect(await under.messageOfLastSeal(first)).toBe(message);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["endpoint.txt"]);
      expect((await workspaces.changes(project, first, head)).paths).toEqual(["endpoint.txt", "model.txt"]);
      expect(await under.read(path, "prices.txt")).toBe("12\n");
      expect(await under.read(path, "README.md")).toBe("A shop, half described.\n");
      expect(await under.read(path, "notes/new.txt")).toBe("left by a run\n");
      expect(await under.read(path, "old.txt")).toBeUndefined();
      expect(await workspaces.marksLeft(project, first)).toEqual([]);

      const done = await workspaces.seal(project, first, labelOf(3));
      const loose = ["README.md", "notes/new.txt", "old.txt"];
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(loose);
      expect(await workspaces.integrate(project, first, done)).toEqual({ kind: "merged", commit: done });
      const entered = await workspaces.compareWithTrunk(project, second, [trunk]);
      expect(entered).toMatchObject({
        entries: [
          { title: "Do the step 1", paths: ["model.txt"] },
          { title: "Do the step 2", paths: ["endpoint.txt"] },
          { title: "Do the step 3", paths: loose },
        ],
      });
    });

    it("lets a step that is sealed again find where it began, and take the place of its commit", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealStepsAndLeaveLoose(under, {
        steps: [{ "model.txt": "a book\n" }, { "endpoint.txt": "GET /books\n" }],
        loose: { "notes.txt": "mended\n" },
      });
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);
      await workspaces.seal(project, first, { ...labelOf(3), step: 1 });

      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual([]);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(["endpoint.txt", "notes.txt"]);
    });

    it("seals what the folder holds on the newer trunk, and not the candidate that was taken before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealStepsAndLeaveLoose(under, { steps: [], loose: { "model.txt": "a book\n" } });
      await workspaces.candidate(project, first, roundOf(1));
      await under.moveTrunk("prices.txt", "12\n");
      const { path } = await workspaces.putOnTrunk(project, first);

      expect(await workspaces.keptCandidate(project, first)).toBeUndefined();
      const commit = await workspaces.seal(project, first, labelOf(1));
      expect((await workspaces.changes(project, first, commit)).paths).toEqual(["model.txt"]);
      expect(await under.read(path, "prices.txt")).toBe("12\n");
    });

    it("still knows that a step which changed nothing was sealed, and seals it once", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealStepsAndLeaveLoose(under, { steps: [{ "model.txt": "a book\n" }, {}] });
      await under.moveTrunk("prices.txt", "12\n");
      const { path } = await workspaces.putOnTrunk(project, first);
      const head = await workspaces.streamHead(project, first);

      await under.write(path, "late.txt", "written after the seal\n");
      expect(await workspaces.seal(project, first, labelOf(2))).toBe(head);
      expect(await under.read(path, "late.txt")).toBeUndefined();
    });

    it("brings the folder of a shelved stream back first", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const loose = { "notes.txt": "left by a run\n" };
      const path = await sealStepsAndLeaveLoose(under, { steps: [{ "model.txt": "a book\n" }], loose });
      await workspaces.shelve(project, first);
      await under.moveTrunk("prices.txt", "12\n");

      expect(await workspaces.putOnTrunk(project, first)).toEqual({ stream: first, path });
      expect(await under.read(path, "model.txt")).toBe("a book\n");
      expect(await under.read(path, "notes.txt")).toBe("left by a run\n");
      expect(await under.read(path, "prices.txt")).toBe("12\n");
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
    });
  });
}

function describeClashes(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting work on top of a trunk that changed the same lines`, () => {
    it("leaves both versions of loose work, names the file, and keeps the sealed steps apart from it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const loose = { "prices.txt": "8\n" };
      const path = await sealStepsAndLeaveLoose(under, { steps: [{ "model.txt": "a book\n" }], loose });
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);

      expect(await under.read(path, "prices.txt")).toMatch(HOLDS_12_AND_8);
      expect(await workspaces.marksLeft(project, first)).toMatchObject([
        { path: "prices.txt", line: 1 },
        { path: "prices.txt", line: 5 },
      ]);
      await workspaces.prepare(project, first);
      expect(await under.read(path, "prices.txt")).toBe("12\n");
      expect(await under.read(path, "model.txt")).toBe("a book\n");
      await under.write(path, "prices.txt", "<<<<<<< how a clash looks\n");
      expect(await workspaces.marksLeft(project, first)).toEqual([]);
    });

    it("holds the work of every sealed step once its workspace is made ready again, and still names the marks that a sealed step holds", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const steps = [
        { "model.txt": "a book\n" },
        { "prices.txt": "8\n", "notes.txt": "cheaper\n" },
        { "endpoint.txt": "GET /books\n" },
      ];
      const loose = { "scratch.txt": "left by a run\n" };
      const path = await sealStepsAndLeaveLoose(under, { steps, loose });
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);
      expect(await under.read(path, "scratch.txt")).toBe("left by a run\n");

      for (const _time of ["first", "second"]) {
        expect(await workspaces.prepare(project, first)).toEqual({ stream: first, path });
        expect(await under.read(path, "scratch.txt")).toBeUndefined();
        expect(await under.read(path, "model.txt")).toBe("a book\n");
        expect(await under.read(path, "notes.txt")).toBe("cheaper\n");
        expect(await under.read(path, "endpoint.txt")).toBe("GET /books\n");
        expect(await under.read(path, "prices.txt")).toMatch(HOLDS_12_AND_8);
        expect(await pathsWithMarks(under)).toEqual(["prices.txt"]);
      }
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["notes.txt", "prices.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(["endpoint.txt"]);

      await under.write(path, "prices.txt", "9\n");
      await workspaces.seal(project, first, labelOf(4));
      await workspaces.prepare(project, first);
      await under.write(path, "prices.txt", "<<<<<<< how a clash looks\n");
      expect(await workspaces.marksLeft(project, first)).toEqual([]);
    });

    it("names no more a file whose marks were loose once its workspace is made ready again, beside one that a sealed step holds", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const steps = [{ "prices.txt": "8\n" }];
      const path = await sealStepsAndLeaveLoose(under, { steps, loose: { "README.md": "Books.\n" } });
      await under.moveTrunk("prices.txt", "12\n");
      await under.moveTrunk("README.md", "Maps.\n");
      await workspaces.putOnTrunk(project, first);
      expect((await pathsWithMarks(under)).sort()).toEqual(["README.md", "prices.txt"]);

      await workspaces.prepare(project, first);
      await under.write(path, "README.md", "<<<<<<< how a clash looks\n");
      expect(await pathsWithMarks(under)).toEqual(["prices.txt"]);
    });

    it("leaves one pair of marks in a file that two steps and the loose work changed after the trunk did", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const steps = [{ "prices.txt": "6\n" }, { "prices.txt": "7\n" }];
      const path = await sealStepsAndLeaveLoose(under, { steps, loose: { "prices.txt": "8\n" } });
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);

      expect(await under.read(path, "prices.txt")).toMatch(HOLDS_12_AND_8);
      expect(await pathsWithMarks(under)).toEqual(["prices.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["prices.txt"]);
    });

    it("takes the version of the trunk for a file that a program makes, and leaves no mark in it", async () => {
      const under = await make({ ...STARTING_FILES, "lock.yaml": "lock: 1\n" });
      const { workspaces } = under;
      const project = { ...under.project, generated: ["lock.yaml"] };
      const steps = [{ "lock.yaml": "lock: 3\n", "model.txt": "a book\n" }];
      const loose = { "lock.yaml": "lock: 4\n", "prices.txt": "8\n" };
      const path = await sealStepsAndLeaveLoose(under, { steps, loose });
      await under.moveTrunk("lock.yaml", "lock: 2\n");
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);

      expect(await under.read(path, "lock.yaml")).toBe("lock: 2\n");
      expect(await pathsWithMarks(under)).toEqual(["prices.txt"]);
      expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
      await workspaces.prepare(project, first);
      expect(await under.read(path, "lock.yaml")).toBe("lock: 2\n");
    });

    it("still names the marks that nobody settled when the trunk moves again elsewhere", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const path = await sealStepsAndLeaveLoose(under, { steps: [{ "prices.txt": "8\n" }] });
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.putOnTrunk(project, first);

      expect(await under.read(path, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.read(path, "prices.txt")).toMatch(HOLDS_12_AND_8);
      expect(await pathsWithMarks(under)).toEqual(["prices.txt"]);
    });
  });
}

function describeWorkWithNothingToMove(name: string, make: MakeWorkspaces): void {
  describe(`${name}, putting on the trunk a stream that has nothing to move`, () => {
    it("leaves a stream with no work at the trunk as it is now, with nothing loose", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      for (const stream of [first, second]) {
        await under.moveTrunk("maps.txt", `a map for ${stream}\n`);
        const { path } = await workspaces.putOnTrunk(project, stream);

        expect(await under.read(path, "maps.txt")).toBe(`a map for ${stream}\n`);
        expect(await workspaces.streamHead(project, stream)).toBe(await under.trunk());
        const { commit } = await workspaces.candidate(project, stream, roundOf(1));
        expect(await workspaces.changes(project, stream, commit)).toMatchObject({ paths: [] });
      }
    });

    it("leaves work that stands on the trunk as it is now exactly as it is, with what a run wrote since", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const loose = { "README.md": "Books.\n" };
      const path = await sealStepsAndLeaveLoose(under, { steps: [{ "prices.txt": "8\n" }], loose });
      await under.moveTrunk("prices.txt", "12\n");
      await workspaces.putOnTrunk(project, first);
      await under.write(path, "README.md", "Books and maps.\n");
      await under.write(path, "late.txt", "written since\n");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      const head = await workspaces.streamHead(project, first);
      const marks = await workspaces.marksLeft(project, first);
      expect(marks).toHaveLength(2);

      expect(await workspaces.putOnTrunk(project, first)).toEqual({ stream: first, path });
      expect(await workspaces.streamHead(project, first)).toBe(head);
      expect(await under.read(path, "README.md")).toBe("Books and maps.\n");
      expect(await under.read(path, "late.txt")).toBe("written since\n");
      expect(await workspaces.marksLeft(project, first)).toEqual(marks);
      expect(await workspaces.keptCandidate(project, first)).toBe(commit);
    });
  });
}
