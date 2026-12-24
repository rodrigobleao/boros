import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * The lint rules of this repository are tested against real files with the real configuration.
 * Each fixture marks the lines that break a rule with `// expect: <rule>`. Biome runs over the
 * fixtures, and the lines it reports must be exactly the marked ones.
 */

/** This file is at tools/verify/src, three folders below the root of the repository. */
const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");
const FIXTURES_DIR = "lint-rules/fixtures";
/** A configuration that extends the main one only to include the fixtures, which the normal run skips. */
const FIXTURE_CONFIG_DIR = "lint-rules/fixture-config";
const BIOME_BIN = "node_modules/.bin/biome";
const EXPECT_MARKER = /\/\/ expect: (\S+)/;
const PLUGIN_CATEGORY = "plugin";
/** A plugin finding starts with its rule name: "boros/no-loose-number: give this number a name." */
const PLUGIN_RULE_NAME = /^(boros\/[a-z-]+):/;
const FIRST_LINE = 1;

/**
 * The one rule that needs the types of the whole project. With it on, Biome looks at every folder
 * and refuses the second configuration it finds, so the fixtures are linted without it and the rule
 * has a test of its own below.
 */
const TYPED_RULE = "nursery/noFloatingPromises";

/** A test whose property assertion is not awaited: its failure would be reported outside the test. */
const FLOATING_ASSERTION = `import * as fc from "fast-check";

fc.assert(fc.property(fc.nat(), (n) => n >= 0));
`;

const ReportSchema = z.object({
  diagnostics: z.array(
    z.object({
      category: z.string(),
      message: z.string(),
      location: z.object({ path: z.string(), start: z.object({ line: z.number() }) }),
    }),
  ),
});

function fixtureFiles(dir: string): string[] {
  return readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return fixtureFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function expectedFindings(): string[] {
  return fixtureFiles(FIXTURES_DIR).flatMap((path) =>
    readFileSync(join(REPO_ROOT, path), "utf8")
      .split("\n")
      .flatMap((line, index) => {
        const rule = EXPECT_MARKER.exec(line)?.[1];
        return rule ? [`${path}:${index + FIRST_LINE} ${rule}`] : [];
      }),
  );
}

function reportedFindings(): string[] {
  const run = spawnSync(
    BIOME_BIN,
    [
      "lint",
      `--config-path=${FIXTURE_CONFIG_DIR}`,
      `--skip=${TYPED_RULE}`,
      "--reporter=json",
      "--max-diagnostics=none",
      FIXTURES_DIR,
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const report = ReportSchema.parse(JSON.parse(run.stdout));
  return report.diagnostics.map((diagnostic) => {
    const rule =
      diagnostic.category === PLUGIN_CATEGORY
        ? (PLUGIN_RULE_NAME.exec(diagnostic.message)?.[1] ?? diagnostic.message)
        : diagnostic.category;
    return `${diagnostic.location.path}:${diagnostic.location.start.line} ${rule}`;
  });
}

describe("the lint rules", () => {
  it("report exactly the lines that the fixtures mark, and nothing else", () => {
    expect(reportedFindings().sort()).toEqual(expectedFindings().sort());
  });

  it("have at least one marked line per rule, so no rule goes untested", () => {
    const tested = new Set(expectedFindings().map((finding) => finding.split(" ")[1]));
    expect([...tested].sort()).toEqual([
      "boros/no-ambient-randomness",
      "boros/no-clock-bound",
      "boros/no-fixed-wait",
      "boros/no-loose-number",
      "boros/no-type-assertion",
      "lint/style/noRestrictedGlobals",
      "lint/style/noRestrictedImports",
    ]);
  });

  it("report a promise that nobody waits for, such as a property assertion that is not awaited", () => {
    // Inside the repository and not in the fixtures, so the normal configuration is the one that applies.
    const dir = mkdtempSync(join(REPO_ROOT, "tools", "verify", "floating-"));
    try {
      writeFileSync(join(dir, "floating.test.ts"), FLOATING_ASSERTION);
      const run = spawnSync(
        BIOME_BIN,
        ["lint", "--reporter=json", "--max-diagnostics=none", relative(REPO_ROOT, dir)],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      const categories = ReportSchema.parse(JSON.parse(run.stdout)).diagnostics.map(
        (found) => found.category,
      );
      expect(categories).toEqual([`lint/${TYPED_RULE}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
