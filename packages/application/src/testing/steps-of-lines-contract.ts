import type { NamedLine } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const SHOP = "A shop.\n";

function asksTwice({ workspaces, project }: WorkspacesUnderTest, judged: Judged) {
  return async (...lines: readonly NamedLine[]) => {
    const steps = await workspaces.stepsThatWroteLines(project, first, judged, lines);
    expect(await workspaces.stepsThatWroteLines(project, first, judged, lines)).toEqual(steps);
    return steps;
  };
}

type Judged = Parameters<WorkspacesUnderTest["workspaces"]["stepsThatWroteLines"]>[2];

const at = (path: string, line: number): NamedLine => ({ path, line });

export function describeStepsThatWroteLines(name: string, make: MakeWorkspaces): void {
  describe(`${name}, telling the steps that wrote the lines of a refusal`, () => {
    it("answers the step whose commit last wrote each line, in order and each once, wherever a later step moved the line to", async () => {
      const under = await make(STARTING_FILES);
      await sealed(under, first, { "model.txt": "one\ntwo\nthree\n" }, 1);
      await sealed(under, first, { "model.txt": "zero\none\nTWO\nthree\n", "page.txt": "books\n" }, 2);
      const judged = await sealed(under, first, { "end.txt": "the end\n" }, 3);
      const ask = asksTwice(under, judged);

      expect(await ask(at("model.txt", 1))).toEqual([1]);
      expect(await ask(at("model.txt", 2))).toEqual([0]);
      expect(await ask(at("model.txt", 3))).toEqual([1]);
      expect(await ask(at("model.txt", 4))).toEqual([0]);
      expect(await ask(at("model.txt", 3), at("model.txt", 2))).toEqual([0, 1]);
      const all = [at("end.txt", 1), at("page.txt", 1), at("model.txt", 4), at("model.txt", 2)];
      expect(await ask(...all)).toEqual([0, 1, 2]);
      expect(await ask()).toEqual([]);
    });

    it("answers for a line that the trunk wrote every step that changed its file, and no other step", async () => {
      const under = await make(STARTING_FILES);
      await sealed(under, first, { "README.md": `${SHOP}With maps.\n` }, 1);
      await sealed(under, first, { "model.txt": "a book\n" }, 2);
      const judged = await sealed(under, first, { "README.md": `${SHOP}With maps.\nAnd books.\n` }, 3);
      const ask = asksTwice(under, judged);

      expect(await ask(at("README.md", 1))).toEqual([0, 2]);
      expect(await ask(at("README.md", 2))).toEqual([0]);
    });

    it("answers for a line that the file does not have, and for a file that is gone, the steps that changed that file", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const { path } = await workspaces.reopen(project, first);
      await under.remove(path, "prices.txt");
      const judged = await workspaces.seal(project, first, labelOf(2));
      const ask = asksTwice(under, judged);

      expect(await ask(at("model.txt", 2))).toEqual([0]);
      expect(await ask(at("prices.txt", 1))).toEqual([1]);
    });

    it("answers no step for a path that the stream did not change, or changed and put back, whatever the path says", async () => {
      const under = await make(STARTING_FILES);
      await sealed(under, first, { "model.txt": "a book\n", "prices.txt": "12\n" }, 1);
      const judged = await sealed(under, first, { "prices.txt": STARTING_FILES["prices.txt"] }, 2);
      const ask = asksTwice(under, judged);

      const outside = ["README.md", "prices.txt", "odel.txt", "../model.txt", "/model.txt", "./model.txt"];
      const orders = ["--output=model.txt", "-L1,1", ":(glob)*", "HEAD:model.txt", "", "missing.txt"];
      for (const path of [...outside, ...orders]) expect(await ask(at(path, 1))).toEqual([]);
      expect(await ask(at("README.md", 1), at("model.txt", 1))).toEqual([0]);
    });

    it("reads a number in the files that were judged: on a newer trunk in a file that both have alike, and never in one that differs", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "prices.txt": "12\n", "model.txt": "one\n" }, 1);
      const head = await sealed(under, first, { "prices.txt": "12\n14\n", "model.txt": "one\ntwo\n" }, 2);
      await under.moveTrunk("README.md", `${SHOP}With maps.\n`);
      const onTrunk = await workspaces.onTrunk(project, first, head);
      expect(onTrunk).not.toBe(head);
      expect(await asksTwice(under, onTrunk)(at("model.txt", 2))).toEqual([1]);
      expect(await asksTwice(under, onTrunk)(at("README.md", 2))).toEqual([]);

      const other = await workspaces.trunkHead(project);
      expect(await asksTwice(under, head)(at("prices.txt", 2))).toEqual([1]);
      expect(await asksTwice(under, other)(at("prices.txt", 2))).toEqual([0, 1]);
    });

    it("answers after the trunk moved under the stream what it answered before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "one\n" }, 1);
      const verified = await sealed(under, first, { "model.txt": "one\ntwo\n" }, 2);
      await under.moveTrunk("README.md", `${SHOP}With maps.\n`);
      const rebased = await workspaces.integrate(project, first, verified);
      if (rebased.kind !== "rebased") throw new Error(`The stream was ${rebased.kind}, not rebased.`);
      const ask = asksTwice(under, rebased.head);

      expect(await ask(at("model.txt", 1))).toEqual([0]);
      expect(await ask(at("model.txt", 2))).toEqual([1]);
      expect(await ask(at("README.md", 2))).toEqual([]);
    });

    it("answers for work put on top of the trunk again the step of its one new commit, whichever step wrote the line before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "one\n" }, 1);
      await sealed(under, first, { "page.txt": "books\n" }, 2);
      await under.moveTrunk("README.md", `${SHOP}With maps.\n`);
      await workspaces.replant(project, first);
      const judged = await workspaces.seal(project, first, { ...labelOf(3), step: 1 });
      const ask = asksTwice(under, judged);

      expect(await ask(at("model.txt", 1))).toEqual([1]);
      expect(await ask(at("page.txt", 1))).toEqual([1]);
    });

    it("names no step that a new plan replaced: a line of its commit is of the new steps that changed the file", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      await sealed(under, first, { "model.txt": "one\n" }, 1);
      await sealed(under, first, { "model.txt": "one\ntwo\n" }, 2);
      await sealed(under, first, { "model.txt": "one\ntwo\nthree\n", "page.txt": "books\n" }, 3);
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "one\ntwo\nthree\nfour\n");
      const judged = await workspaces.seal(project, first, { ...labelOf(4), step: 1 });
      const ask = asksTwice(under, judged);

      expect(await ask(at("model.txt", 1))).toEqual([0]);
      expect(await ask(at("model.txt", 4))).toEqual([1]);
      expect(await ask(at("model.txt", 2))).toEqual([0, 1]);
      expect(await ask(at("page.txt", 1))).toEqual([]);
    });

    it("changes nothing in the workspace, and answers for a stream that is shelved what it answered before", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const judged = await sealed(under, first, { "model.txt": "a book\n" });
      const { path } = await workspaces.reopen(project, first);
      await under.write(path, "model.txt", "changed since\na book\n");
      await under.write(path, "late.txt", "written after the seal\n");
      const ask = asksTwice(under, judged);

      expect(await ask(at("model.txt", 1), at("late.txt", 1))).toEqual([0]);
      expect(await under.read(path, "model.txt")).toBe("changed since\na book\n");
      expect(await under.read(path, "late.txt")).toBe("written after the seal\n");
      await workspaces.shelve(project, first);
      expect(await ask(at("model.txt", 1))).toEqual([0]);
      expect(await under.read(path, "late.txt")).toBeUndefined();
    });

    it("fails for a stream that has no work", async () => {
      const { workspaces, project } = await make(STARTING_FILES);
      const judged = await workspaces.trunkHead(project);
      const asked = workspaces.stepsThatWroteLines(project, first, judged, [at("README.md", 1)]);
      await expect(asked).rejects.toThrow(first);
    });
  });
}
