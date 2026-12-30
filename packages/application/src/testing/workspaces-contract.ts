import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeComparisonWithApproved } from "./approved-comparison-contract.ts";
import { describePathsThatClash } from "./clashing-paths-contract.ts";
import { describeDiscarding } from "./discarding-contract.ts";
import { describeFilesChangedSince } from "./files-changed-contract.ts";
import { describeKeptCandidates } from "./kept-candidate-contract.ts";
import { describeOnTrunk } from "./on-trunk-contract.ts";
import { describeFilesPassedByRemoteChecks } from "./passed-files-contract.ts";
import { describePuttingOnTrunk } from "./put-on-trunk-contract.ts";
import { describeRebasedOnto } from "./rebased-onto-contract.ts";
import { describeIssueReferencesInMessage } from "./requested-lines-contract.ts";
import { describeKeepingReviewed } from "./reviewed-contract.ts";
import { describeShelving } from "./shelving-contract.ts";
import { describePathsChangedBySeal } from "./step-paths-contract.ts";
import { describeStepsThatWroteLines } from "./steps-of-lines-contract.ts";
import { describeStreamHead } from "./stream-head-contract.ts";
import { describeTrunkCommitUnder } from "./trunk-commit-contract.ts";
import { describeTheWayIntoTheTrunk } from "./trunk-contract.ts";
import { describeReadingTheTrunk } from "./trunk-reading-contract.ts";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  sealed,
  second,
} from "./workspaces-under-test.ts";

/**
 * What the application is owed by whatever holds the workspaces of its streams and their way into
 * the trunk, in terms of the port alone. An adapter calls this from its own tests, on a project
 * that needs no network. Every case also asks a thing twice, as the application does after a crash.
 */
export function describeWorkspaces(name: string, make: MakeWorkspaces): void {
  describe(`${name}, as the workspace of a stream`, () => {
    it("is a folder that holds the files of the trunk, and the same folder however it is asked for", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const prepared = await workspaces.prepare(project, first);

      expect(prepared.stream).toBe(first);
      expect(await under.read(prepared.path, "README.md")).toBe("A shop.\n");
      expect(await under.read(prepared.path, "model.txt")).toBeUndefined();
      expect(await workspaces.locate(project, first)).toEqual(prepared);
      expect(await workspaces.reopen(project, first)).toEqual(prepared);
      expect(await workspaces.prepare(project, first)).toEqual(prepared);
    });

    it("cannot be located before it was made ready", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
      await workspaces.prepare(project, second);
      await expect(workspaces.locate(project, first)).rejects.toThrow(first);
      await expect(
        workspaces.added(project, first, CommitIdSchema.parse(await under.trunk())),
      ).rejects.toThrow(first);
    });

    it("keeps what no commit holds when it is opened again, and loses it when it is made ready again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "half-done.txt", "left by a run\n");
      await under.write(path, "README.md", "changed and never committed\n");

      await workspaces.reopen(project, first);
      expect(await under.read(path, "half-done.txt")).toBe("left by a run\n");
      expect(await under.read(path, "README.md")).toBe("changed and never committed\n");

      await workspaces.prepare(project, first);
      expect(await under.read(path, "half-done.txt")).toBeUndefined();
      expect(await under.read(path, "README.md")).toBe("A shop.\n");
    });

    it("is one for each stream, and a stream that starts later starts from the trunk as it is then", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const one = await workspaces.prepare(project, first);
      await under.write(one.path, "model.txt", "a book\n");
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const other = await workspaces.prepare(project, second);

      expect(other.path).not.toBe(one.path);
      expect(await under.read(other.path, "model.txt")).toBeUndefined();
      expect(await under.read(other.path, "README.md")).toBe("A shop, with maps.\n");
      expect(await under.read(one.path, "README.md")).toBe("A shop.\n");
    });
  });

  describe(`${name}, sealing a step`, () => {
    it("commits what the workspace holds, once: asked again under the same ask it answers the same commit", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const commit = await workspaces.seal(project, first, labelOf(1));

      expect(commit).toMatch(/^[0-9a-f]{40}$/);
      expect(commit).not.toBe(await under.trunk());
      // What was written since is no part of the step, whoever wrote it.
      await under.write(path, "late.txt", "written after the seal\n");
      expect(await workspaces.seal(project, first, labelOf(1))).toBe(commit);
      expect(await under.read(path, "late.txt")).toBeUndefined();
      expect((await workspaces.changes(project, first, commit)).paths).toEqual(["model.txt"]);
      // The workspace made ready for the next step holds what the step committed.
      await workspaces.prepare(project, first);
      expect(await under.read(path, "model.txt")).toBe("a book\n");
    });

    it("answers the commit the stream was at, when the step changed nothing", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await workspaces.prepare(project, first);
      expect(await workspaces.seal(project, first, labelOf(1))).toBe(await under.trunk());

      const commit = await sealed(under, first, { "model.txt": "a book\n" }, 2);
      expect(await workspaces.seal(project, first, labelOf(3))).toBe(commit);
    });

    it("seals a step that changed nothing once as well: asked again, it commits nothing of what was written since", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      const commit = await workspaces.seal(project, first, labelOf(1));

      await under.write(path, "late.txt", "written after the seal\n");
      expect(await workspaces.seal(project, first, labelOf(1))).toBe(commit);
      expect(await under.read(path, "late.txt")).toBeUndefined();
      // The step after it is sealed as any other, and holds its own work alone.
      const next = await sealed(under, first, { "model.txt": "a book\n" }, 2);
      expect(next).not.toBe(commit);
      expect((await workspaces.changes(project, first, next)).paths).toEqual(["model.txt"]);
    });

    it("makes one commit for each step, each on top of the one before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const model = await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const endpoint = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);

      expect(endpoint).not.toBe(model);
      expect((await workspaces.changes(project, first, model)).paths).toEqual(["model.txt"]);
      expect((await workspaces.changes(project, first, endpoint)).paths).toEqual([
        "endpoint.txt",
        "model.txt",
      ]);
    });

    it("commits the candidate of the last round, and discards what was written after it was taken", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      await workspaces.candidate(project, first, roundOf(1));
      await under.write(path, "model.txt", "a book\nand a line that no gate saw\n");
      await under.write(path, "late.txt", "written by a gate\n");
      const commit = await workspaces.seal(project, first, labelOf(1));

      expect(await under.read(path, "model.txt")).toBe("a book\n");
      expect(await under.read(path, "late.txt")).toBeUndefined();
      expect(await workspaces.changes(project, first, commit)).toMatchObject({
        paths: ["model.txt"],
        lines: 1,
      });

      // That candidate is spent: a step that no round of gates came before commits what the workspace holds.
      const next = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
      expect((await workspaces.changes(project, first, next)).paths).toEqual(["endpoint.txt", "model.txt"]);
    });
  });

  describe(`${name}, taking the candidate of a round of gates`, () => {
    it("answers the same candidate when the round asks again, whatever was written since, and another to a new round", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const taken = await workspaces.candidate(project, first, roundOf(1));

      expect(taken.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(await under.read(path, "model.txt")).toBe("a book\n");
      await under.write(path, "model.txt", "a book, changed since\n");
      expect(await workspaces.candidate(project, first, roundOf(1))).toEqual(taken);
      expect(await under.read(path, "model.txt")).toBe("a book, changed since\n");
      expect((await workspaces.candidate(project, first, roundOf(2))).commit).not.toBe(taken.commit);
    });

    it("adds the lines that are new since the stream left the trunk, each with its file and number, the same when asked again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "README.md", "A shop.\nWith maps.\n");
      await under.write(path, "prices.txt", "12\n");
      const taken = await workspaces.candidate(project, first, roundOf(2));
      await under.write(path, "late.txt", "written after the candidate was taken\n");
      await under.moveTrunk("trunk.txt", "other work\n");
      const added = [
        { file: { kind: "named", path: "README.md" }, line: 2, text: "With maps." },
        { file: { kind: "named", path: "model.txt" }, line: 1, text: "a book" },
        { file: { kind: "named", path: "prices.txt" }, line: 1, text: "12" },
      ];

      expect(await workspaces.added(project, first, taken.commit)).toEqual(added);
      expect(await workspaces.added(project, first, taken.commit)).toEqual(added);
      expect(await workspaces.candidate(project, first, roundOf(2))).toEqual(taken);
      expect(await under.read(path, "late.txt")).toBe("written after the candidate was taken\n");
    });

    it("adds a line that repeats one the file already held, and counts it among the lines it changes", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "prices.txt", "10\n20\n10\n");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      const added = [
        { file: { kind: "named", path: "prices.txt" }, line: 2, text: "20" },
        { file: { kind: "named", path: "prices.txt" }, line: 3, text: "10" },
      ];

      expect(await workspaces.added(project, first, commit)).toEqual(added);
      expect(await workspaces.added(project, first, commit)).toEqual(added);
      expect(await workspaces.changes(project, first, commit)).toEqual({
        paths: ["prices.txt"],
        lines: 2,
        tookFrom: [],
      });
    });

    it("adds no line for a candidate that only takes lines away", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "README.md", "");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));

      expect(await workspaces.added(project, first, commit)).toEqual([]);
      expect(await workspaces.added(project, first, commit)).toEqual([]);
    });

    it("is what a copy is made of, in a folder of its own that is written again each time", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      const { commit } = await workspaces.candidate(project, first, roundOf(1));
      await under.write(path, "model.txt", "a book, changed since\n");
      const folder = await workspaces.export(project, first, commit);

      expect(folder).not.toBe(path);
      expect(await under.read(folder, "model.txt")).toBe("a book\n");
      expect(await under.read(folder, "README.md")).toBe("A shop.\n");
      await under.write(folder, "junk.txt", "left by a gate\n");
      expect(await workspaces.export(project, first, commit)).toBe(folder);
      expect(await under.read(folder, "junk.txt")).toBeUndefined();
      expect(await under.read(folder, "model.txt")).toBe("a book\n");
      expect(await under.read(path, "model.txt")).toBe("a book, changed since\n");
    });

    it("is what the remote is offered, apart from its trunk, and a later one takes its place there", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      const trunk = await under.trunk();
      await under.write(path, "model.txt", "a book\n");
      const one = await workspaces.candidate(project, first, roundOf(1));
      expect(await under.offered(first)).toBeUndefined();

      await workspaces.offer(project, first, one.commit);
      await workspaces.offer(project, first, one.commit);
      expect(await under.offered(first)).toBe(one.commit);
      expect(await under.offered(second)).toBeUndefined();
      expect(await under.trunk()).toBe(trunk);

      await under.write(path, "model.txt", "a better book\n");
      const other = await workspaces.candidate(project, first, roundOf(2));
      await workspaces.offer(project, first, other.commit);
      expect(await under.offered(first)).toBe(other.commit);
    });
  });

  describeTrunkCommitUnder(name, make);
  describeKeptCandidates(name, make);
  describeFilesChangedSince(name, make);
  describeOnTrunk(name, make);
  describeFilesPassedByRemoteChecks(name, make);
  describeKeepingReviewed(name, make);
  describeComparisonWithApproved(name, make);
  describeShelving(name, make);
  describeDiscarding(name, make);
  describeTheWayIntoTheTrunk(name, make);
  describePuttingOnTrunk(name, make);
  describeRebasedOnto(name, make);
  describeStreamHead(name, make);
  describePathsThatClash(name, make);
  describeReadingTheTrunk(name, make);
  describePathsChangedBySeal(name, make);
  describeStepsThatWroteLines(name, make);
  describeIssueReferencesInMessage(name, make);
}
