import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const COMMAND_OF_THE_RULES = join(import.meta.dirname, "cli.ts");
const EXIT_OF_BROKEN_RULES = 1;

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "AGENTS.md": "# Working in this repository\n",
  "docs/glossary.md": "# Glossary\n",
  "docs/adr/0001-a-decision.md": "# 0001. A decision\n",
  "docs/parity/capabilities.yaml":
    "capabilities:\n  - id: one\n    capability: one thing\n    status: kept\n",
  "biome.json": JSON.stringify({
    overrides: [
      {
        includes: ["!**/*.test.ts", "!**/testing/**"],
        linter: { rules: { complexity: { noExcessiveLinesPerFunction: "error" } } },
      },
    ],
  }),
  "packages/kernel/src/ids.test.ts":
    "export const one = 1;\n// @ts-expect-error\nexport const two: number = 'two';\n",
};

const repositoryRoot = mkdtempSync(join(tmpdir(), "boros-verify-cli-"));
afterAll(() => rmSync(repositoryRoot, { recursive: true, force: true }));

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(repositoryRoot, path, ".."), { recursive: true });
  writeFileSync(join(repositoryRoot, path), text);
}
execFileSync("git", ["init", "--quiet"], { cwd: repositoryRoot });

describe("the command of the repository rules", () => {
  it("refuses a line that turns a check off in a file that was not swept, and says so on its error output", () => {
    const rules = spawnSync(process.execPath, [COMMAND_OF_THE_RULES], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });

    expect(rules.stdout).toBe("Repository rules: 1 broken.\n");
    expect(rules.stderr).toContain(
      "packages/kernel/src/ids.test.ts:2  boros/no-suppression\n  This line turns a check off: @ts-expect-error.\n",
    );
    expect(rules.status).toBe(EXIT_OF_BROKEN_RULES);
  });
});
