import { join } from "node:path";
import { type AddedLine, findKeysInAddedLines } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listPathsGitDoesNotIgnore } from "../git-paths.ts";
import { canFileDeclareTests } from "../names/file-kinds.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "../repository-files.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

function linesOfFileAsAdded(repository: RepositoryFiles, path: string): AddedLine[] {
  return readTextOfRepositoryFile(repository, path)
    .split("\n")
    .map((text, index) => ({ file: { kind: "named", path }, line: index + 1, text }));
}

describe("the test files of this repository", () => {
  it("hold no line that the check for keys refuses, as if each of their lines were added", () => {
    const repository: RepositoryFiles = {
      root: REPOSITORY_ROOT,
      paths: listPathsGitDoesNotIgnore(REPOSITORY_ROOT),
    };
    const testPaths = repository.paths.filter(canFileDeclareTests);

    expect(testPaths).toContain("tools/verify/src/tests/test-files-hold-no-key.test.ts");
    expect(testPaths.flatMap((path) => findKeysInAddedLines(linesOfFileAsAdded(repository, path)))).toEqual(
      [],
    );
  });
});
