import { describe, expect, it } from "vitest";
import type { Awaitable, CodeMap, WorkspaceRef } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

/** What the contract of the map of a project is given to work on. */
export type CodeMapUnderTest = {
  readonly codeMap: CodeMap;
  readonly project: ProjectConfig;
  /** A workspace of the project that holds exactly the files that were asked for. */
  readonly workspace: WorkspaceRef;
  /** A workspace of the project that is not there: its folder was never made. */
  readonly missing: WorkspaceRef;
  /** Writes a file in the workspace, as a run does, so that the project holds it from then on. */
  write(path: string, content: string): Awaitable<void>;
  /** Every file that the workspace holds now, path and content. */
  held(): Awaitable<Readonly<Record<string, string>>>;
};

/** Makes a fresh world with a workspace that holds the given files, path and content. */
export type MakeCodeMap = (files: Readonly<Record<string, string>>) => Awaitable<CodeMapUnderTest>;

/** A project with a few modules, whose whole map is longer than the smallest sizes asked for. */
const PROJECT_FILES = {
  "README.md": "# Shop\n\nSells books.\n",
  "package.json": "{}\n",
  "packages/api/package.json": '{\n  "name": "api"\n}\n',
  "packages/api/src/index.ts": "export const start = () => {};\nexport type App = { start: typeof start };\n",
  "docs/guide.md": "one\ntwo\n",
};

/** Files with names that neither the project above nor any map uses, so that a map naming them is seen. */
const STRANGER_FILES = {
  "quokka/zephyr.ts": "export const wombat = 1;\n",
  "marmot.txt": "x\n",
};

/** The words of the paths of the files, without their endings, which no map may borrow from elsewhere. */
function namesIn(files: Readonly<Record<string, string>>): string[] {
  return Object.keys(files).flatMap((path) => path.split(/[/.]/).slice(0, -1));
}

/** A size that no map of these tests reaches: the map is whole at it. */
const ROOMY = 1_000_000;

/** A size that no map of these tests fits in, and that still has room to say that it was cut. */
const FEW = 5;

/** How the suite reads that a map says it was cut: it has the word somewhere. A whole map does not. */
const SAYS_CUT = /\bcut\b/i;

/** The last part of each path: what any map names a file by, whatever folder it lists it under. */
function fileNamesIn(files: Readonly<Record<string, string>>): string[] {
  return Object.keys(files).map((path) => path.split("/").at(-1) ?? path);
}

async function mapOf(under: CodeMapUnderTest, maxChars: number): Promise<string> {
  const { codeMap, project, workspace } = under;
  return codeMap.describe({ project, workspace, maxChars });
}

/**
 * What the application is owed by whatever makes the map of a project for its planner, in terms of
 * the port alone. An adapter calls this from its own tests, on a throwaway folder.
 */
export function describeCodeMap(name: string, make: MakeCodeMap): void {
  describe(`${name}, as the map of a project`, () => {
    it("is never longer than the size it was asked for, and whole when it fits", async () => {
      const under = await make(PROJECT_FILES);
      const whole = await mapOf(under, ROOMY);
      expect(whole.length).toBeGreaterThan(FEW);

      for (const size of [FEW, whole.length - 1]) {
        expect((await mapOf(under, size)).length).toBeLessThanOrEqual(size);
      }
      expect(await mapOf(under, whole.length)).toBe(whole);
      expect(await mapOf(under, whole.length + 1)).toBe(whole);
    });

    it("says that it was cut when it does not fit, and a whole map does not say so", async () => {
      const under = await make(PROJECT_FILES);
      const whole = await mapOf(under, ROOMY);
      expect(whole).not.toMatch(SAYS_CUT);
      expect(await mapOf(under, whole.length - 1)).toMatch(SAYS_CUT);
    });

    it("says that it was cut also at a size too small for the whole first line of the map", async () => {
      const under = await make(PROJECT_FILES);
      for (const size of [FEW, 100]) expect(await mapOf(under, size)).toMatch(SAYS_CUT);
    });

    it("is the empty text, which is no map, when the size cannot hold even that it was cut, and never looks whole", async () => {
      const under = await make(PROJECT_FILES);
      const whole = await mapOf(under, ROOMY);
      for (let size = 0; size < whole.length; size += 1) {
        const text = await mapOf(under, size);
        if (text !== "") expect(text).toMatch(SAYS_CUT);
      }
      expect(await mapOf(under, 0)).toBe("");
    });

    it("names every file of the workspace when it fits", async () => {
      const under = await make(PROJECT_FILES);
      const text = await mapOf(under, ROOMY);
      for (const file of fileNamesIn(PROJECT_FILES)) expect(text).toContain(file);
    });

    it("is made from the workspace as it is when it is asked, after a run wrote in it", async () => {
      const under = await make(PROJECT_FILES);
      const before = await mapOf(under, ROOMY);
      await under.write("pangolin.txt", "x\n");
      expect(before).not.toContain("pangolin");
      expect(await mapOf(under, ROOMY)).toContain("pangolin");
    });

    it("fails for a workspace that is not there", async () => {
      const { codeMap, project, missing } = await make(PROJECT_FILES);
      await expect(codeMap.describe({ project, workspace: missing, maxChars: ROOMY })).rejects.toThrow();
    });

    it("is the same text, to the letter, when it is asked again", async () => {
      const under = await make(PROJECT_FILES);
      const first = await mapOf(under, ROOMY);
      expect(await mapOf(under, ROOMY)).toBe(first);
    });

    it("is the same text for the same files, in another workspace", async () => {
      const first = await mapOf(await make(PROJECT_FILES), ROOMY);
      expect(await mapOf(await make(PROJECT_FILES), ROOMY)).toBe(first);
    });

    it("names only files of the workspace it was asked about", async () => {
      const under = await make(PROJECT_FILES);
      await make(STRANGER_FILES);
      const text = await mapOf(under, ROOMY);
      for (const stranger of namesIn(STRANGER_FILES)) expect(text).not.toContain(stranger);
    });

    it("changes nothing in the workspace: no file is changed, added or removed", async () => {
      const under = await make(PROJECT_FILES);
      expect(await under.held()).toEqual(PROJECT_FILES);
      await mapOf(under, ROOMY);
      await mapOf(under, FEW);
      expect(await under.held()).toEqual(PROJECT_FILES);
    });

    it("is a text that fits and names no file, for a workspace that holds none", async () => {
      const under = await make({});
      await make(STRANGER_FILES);
      expect(await under.held()).toEqual({});
      const whole = await mapOf(under, ROOMY);
      for (const stranger of namesIn(STRANGER_FILES)) expect(whole).not.toContain(stranger);
      expect((await mapOf(under, FEW)).length).toBeLessThanOrEqual(FEW);
    });
  });
}
