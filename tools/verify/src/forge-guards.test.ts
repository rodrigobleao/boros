import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { workflowFindingsOfRepository } from "./forge-guards.ts";

const root = mkdtempSync(join(tmpdir(), "boros-verify-forge-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function repositoryOf(textOfEachPath: Record<string, string>) {
  for (const [path, text] of Object.entries(textOfEachPath)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, paths: Object.keys(textOfEachPath) };
}

const UNPINNED =
  "on: push\npermissions: {}\njobs:\n  one:\n    steps:\n      - uses: actions/setup-node@v7\n";

describe("the workflows of a repository", () => {
  it("are the files of either ending in the folder of the workflows, and no other file", () => {
    const repository = repositoryOf({
      ".github/workflows/one.yml": UNPINNED,
      ".github/workflows/two.yaml": UNPINNED,
      ".github/workflows/notes.txt": UNPINNED,
      ".github/actions/three.yml": UNPINNED,
      "docs/workflows/four.yml": UNPINNED,
    });
    expect(workflowFindingsOfRepository(repository).map((finding) => finding.where)).toEqual([
      ".github/workflows/one.yml",
      ".github/workflows/two.yaml",
    ]);
  });
});
