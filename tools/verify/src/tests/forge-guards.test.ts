import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  dependencyFindingsOfRepository,
  threatModelProofFindingsOfRepository,
  workflowFindingsOfRepository,
} from "../forge-guards.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function repositoryOf(textOfEachPath: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "boros-verify-forge-"));
  roots.push(root);
  for (const [path, text] of Object.entries(textOfEachPath)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, paths: Object.keys(textOfEachPath) };
}

const UNPINNED =
  "on: push\npermissions: {}\njobs:\n  one:\n    steps:\n      - uses: actions/setup-node@v7\n";
const SETTINGS = "minimumReleaseAge: 1440\nallowBuilds: {}\n";
const RANGE = JSON.stringify({ dependencies: { zod: "^4.6.7" } });

describe("the workflows of a repository", () => {
  it("are the files of either ending in the folder of the workflows, and no other file", () => {
    const repository = repositoryOf({
      ".github/workflows/one.yml": UNPINNED,
      ".github/workflows/two.yaml": UNPINNED,
      ".github/workflows/notes.txt": UNPINNED,
      ".github/workflows/old.yml.txt": UNPINNED,
      ".github/actions/three.yml": UNPINNED,
      "docs/workflows/four.yml": UNPINNED,
    });
    expect(workflowFindingsOfRepository(repository).map((finding) => finding.where)).toEqual([
      ".github/workflows/one.yml",
      ".github/workflows/two.yaml",
    ]);
  });
});

describe("the dependencies of a repository", () => {
  it("are read in every manifest, the settings, the lock and the files of the package manager", () => {
    const repository = repositoryOf({
      "package.json": RANGE,
      "packages/kernel/package.json": RANGE,
      "packages/kernel/package.json.md": RANGE,
      "docs/not-a-package.json": RANGE,
      "pnpm-workspace.yaml": "allowBuilds: {}\n",
      "pnpm-lock.yaml": "packages:\n  one@1.0.0:\n    resolution: {tarball: x}\n",
      ".npmrc": "registry=https://example.test\n",
    });
    expect(dependencyFindingsOfRepository(repository).map(({ rule, where }) => `${where} ${rule}`)).toEqual([
      "package.json boros/dependencies-exact",
      "packages/kernel/package.json boros/dependencies-exact",
      "pnpm-workspace.yaml boros/dependencies-release-age",
      "pnpm-lock.yaml boros/dependencies-registry",
      ".npmrc boros/dependencies-source",
    ]);
  });

  it("need the settings of the package manager, and not a lock", () => {
    expect(dependencyFindingsOfRepository(repositoryOf({ "pnpm-workspace.yaml": SETTINGS }))).toEqual([]);
    const without = dependencyFindingsOfRepository(repositoryOf({ "README.md": "# x\n" }));
    expect(without.map((finding) => finding.rule)).toEqual(["boros/dependencies-settings"]);
  });
});

describe("the proofs of the threat model of a repository", () => {
  const threatModel = (proof: string) =>
    `| #   | Threat | Proof |\n| --- | --- | --- |\n| 1 | A threat | ${proof} |\n`;

  it("name the files of the repository and the jobs of its workflows", () => {
    const repository = repositoryOf({
      "docs/threat-model.md": threatModel(
        "`one.test.ts`; the job `one` of the workflow `pins`; the workflow `odd`",
      ),
      "src/one.test.ts": "",
      ".github/workflows/pins.yaml": UNPINNED,
      ".github/workflows/odd.yml": "on: [push\n",
    });
    expect(threatModelProofFindingsOfRepository(repository)).toEqual([]);
  });

  it("are refused when they name what is not there", () => {
    const repository = repositoryOf({
      "docs/threat-model.md": threatModel("`two.test.ts`; the job `two` of the workflow `pins`"),
      ".github/workflows/pins.yml": UNPINNED,
    });
    expect(threatModelProofFindingsOfRepository(repository).map((finding) => finding.problem)).toEqual([
      "`two.test.ts` is given as the proof of threat 1 and is not there.",
      "`two` is given as the proof of threat 1 and is not there.",
    ]);
  });

  it("are not looked for in a repository with no threat model", () => {
    expect(threatModelProofFindingsOfRepository(repositoryOf({ "README.md": "`gone.ts`\n" }))).toEqual([]);
  });
});
