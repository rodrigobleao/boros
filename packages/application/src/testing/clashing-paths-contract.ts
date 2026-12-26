import { type CommitId, MAX_NAMED_CLASHING_PATHS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

type FilesOfOneSeal = Readonly<Record<string, string>>;

async function askAfterTrunkTookFiles(
  under: WorkspacesUnderTest,
  takenByTrunk: FilesOfOneSeal,
  ...steps: readonly FilesOfOneSeal[]
) {
  const { workspaces, project } = under;
  const commits: CommitId[] = [];
  for (const files of steps) commits.push(await sealed(under, second, files, commits.length + 1));
  const head = commits.at(-1);
  if (head === undefined) throw new Error("The stream that asks for the trunk needs a step.");
  const entered = await sealed(under, first, takenByTrunk);
  expect(await workspaces.integrate(project, first, entered)).toEqual({ kind: "merged", commit: entered });
  return { head, outcome: await workspaces.integrate(project, second, head) };
}

async function pathsWithMarksOnceReplanted({ workspaces, project }: WorkspacesUnderTest): Promise<string[]> {
  await workspaces.replant(project, second);
  return [...new Set((await workspaces.marksLeft(project, second)).map((mark) => mark.path))];
}

export function describePathsThatClash(name: string, make: MakeWorkspaces): void {
  describe(`${name}, naming the files in which a stream clashes with the trunk`, () => {
    it("names the one file that both changed, and none that only one of them did", async () => {
      const under = await make(STARTING_FILES);
      const taken = { "prices.txt": "12\n", "README.md": "A shop, with maps.\n" };
      const { outcome } = await askAfterTrunkTookFiles(under, taken, {
        "prices.txt": "8\n",
        "notes.txt": "cheaper\n",
      });

      expect(outcome).toStrictEqual({ kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } });
    });

    it("names several files by the order of their paths, and not by when each was written", async () => {
      const under = await make(STARTING_FILES);
      const taken = { "docs/b.txt": "1\n", "prices.txt": "12\n", "docs.txt": "1\n", "README.md": "Maps.\n" };
      const { outcome } = await askAfterTrunkTookFiles(under, taken, {
        "prices.txt": "8\n",
        "docs/b.txt": "2\n",
        "README.md": "Books.\n",
        "docs.txt": "2\n",
      });

      const paths = ["README.md", "docs.txt", "docs/b.txt", "prices.txt"];
      expect(outcome).toStrictEqual({ kind: "conflict", clashing: { count: 4, paths } });
    });

    it("names the files of every step of the stream, the ones that a replanting then leaves marked", async () => {
      const under = await make(STARTING_FILES);
      const taken = { "prices.txt": "12\n", "README.md": "Maps.\n" };
      const steps = [{ "prices.txt": "8\n" }, { "README.md": "Books.\n" }];
      const { outcome } = await askAfterTrunkTookFiles(under, taken, ...steps);

      const paths = ["README.md", "prices.txt"];
      expect(outcome).toStrictEqual({ kind: "conflict", clashing: { count: 2, paths } });
      expect(await pathsWithMarksOnceReplanted(under)).toEqual(paths);
    });

    it("names the files of the step that clashed when a later one undid it, and the whole work clashes in none", async () => {
      const under = await make(STARTING_FILES);
      const steps = [{ "prices.txt": "8\n", "notes.txt": "cheaper\n" }, { "prices.txt": "10\n" }];
      const { outcome } = await askAfterTrunkTookFiles(under, { "prices.txt": "12\n" }, ...steps);

      expect(outcome).toStrictEqual({ kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } });
      expect(await pathsWithMarksOnceReplanted(under)).toEqual([]);
    });

    it("leaves out a file that a later step undid when the whole work still clashes in another", async () => {
      const under = await make(STARTING_FILES);
      const taken = { "prices.txt": "12\n", "README.md": "Maps.\n" };
      const steps = [{ "prices.txt": "8\n", "README.md": "Books.\n" }, { "prices.txt": "10\n" }];
      const { outcome } = await askAfterTrunkTookFiles(under, taken, ...steps);

      expect(outcome).toStrictEqual({ kind: "conflict", clashing: { count: 1, paths: ["README.md"] } });
      expect(await pathsWithMarksOnceReplanted(under)).toEqual(["README.md"]);
    });

    it("names no more files than are kept of a clash, the first ones, and counts them all", async () => {
      const under = await make(STARTING_FILES);
      const count = MAX_NAMED_CLASHING_PATHS + 1;
      const paths = Array.from({ length: count }, (_, index) => `page-${index + 100}.txt`);
      const filesSaying = (text: string) => Object.fromEntries(paths.map((path) => [path, text]));
      const { outcome } = await askAfterTrunkTookFiles(under, filesSaying("1\n"), filesSaying("2\n"));

      const named = paths.slice(0, MAX_NAMED_CLASHING_PATHS);
      expect(outcome).toStrictEqual({ kind: "conflict", clashing: { count, paths: named } });
    });

    it("answers the same files when asked again, and leaves the trunk, the stream and its folder as they were", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const taken = { "prices.txt": "12\n", "README.md": "Maps.\n" };
      const steps = [{ "prices.txt": "8\n" }, { "README.md": "Books.\n" }];
      const { head, outcome } = await askAfterTrunkTookFiles(under, taken, ...steps);
      const trunk = await under.trunk();

      expect(await workspaces.integrate(project, second, head)).toStrictEqual(outcome);
      expect(outcome).toMatchObject({ clashing: { count: 2, paths: ["README.md", "prices.txt"] } });
      expect(await under.trunk()).toBe(trunk);
      const { path } = await workspaces.locate(project, second);
      expect(await under.read(path, "prices.txt")).toBe("8\n");
      expect(await under.read(path, "README.md")).toBe("Books.\n");
      expect((await workspaces.changes(project, second, head)).paths).toEqual(["README.md", "prices.txt"]);
    });
  });
}
