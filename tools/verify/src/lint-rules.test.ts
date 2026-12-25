import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
const REFUSING_SEVERITIES: readonly string[] = ["error", "warning"];
const ERROR_ON_WARNINGS = "--error-on-warnings";

/**
 * The one rule that needs the types of the whole project. With it on, Biome looks at every folder
 * and refuses the second configuration it finds, so the fixtures are linted without it and the rule
 * has a test of its own below.
 */
const TYPED_RULE = "nursery/noFloatingPromises";

const FLOATING_ASSERTION = `async function holds(): Promise<boolean> {
  return true;
}

holds();
`;

const CYCLE_RULE = "suspicious/noImportCycles";

const FIRST_OF_A_VALUE_CYCLE = `import { second } from "./second.ts";

export function first(): string {
  return \`first, then \${second()}\`;
}
`;

const SECOND_OF_A_VALUE_CYCLE = `import { first } from "./first.ts";

export function second(): string {
  return "second";
}

export function both(): string {
  return first();
}
`;

const FIRST_OF_A_TYPE_CYCLE = `import type { Second } from "./second-type.ts";

export type First = Readonly<{ next?: Second }>;
`;

const SECOND_OF_A_TYPE_CYCLE = `import type { First } from "./first-type.ts";

export type Second = Readonly<{ back?: First }>;
`;

const ReportSchema = z.object({
  diagnostics: z.array(
    z.object({
      category: z.string(),
      severity: z.string(),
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

const PackageSchema = z.object({ scripts: z.object({ lint: z.string() }) });

const LEVEL_THAT_REFUSES = "error";
const BIOME_CONFIGURATION = "biome.json";
const RULE_NAMED_BY_A_PLUGIN_FILE = /([a-z0-9-]+)(?:\.[a-z0-9-]+)?\.grit$/;
const PLUGIN_THAT_HOLDS_FEWER_FILES = "lint-rules/no-swallowed-failure.bare-answer.grit";
const MOST_FILES_HELD_OFF_THE_BARE_ANSWER = 18;
const FILE_HELD_OFF_A_PLUGIN = /^!(.+)$/;
const HELD_OFF_FILE_LISTED_IN_THE_README = /^- `([^`]+)`$/gm;

const RulesSchema = z.record(z.string(), z.unknown());
const BiomeSchema = z.object({
  plugins: z.array(
    z.union([
      z.string().transform((path) => ({ path, includes: [] })),
      z.object({ path: z.string(), includes: z.array(z.string()) }),
    ]),
  ),
  linter: z.object({ rules: RulesSchema }),
  overrides: z.array(z.object({ linter: z.object({ rules: RulesSchema }).optional() })),
});
const GroupSchema = z.record(z.string(), z.union([z.string(), z.object({ level: z.string() })]));

function rulesNamedToRefuse(rules: Record<string, unknown>): string[] {
  return Object.entries(rules).flatMap(([group, named]) => {
    const parsed = GroupSchema.safeParse(named);
    if (!parsed.success) return [];
    return Object.entries(parsed.data)
      .filter(([, setting]) => (typeof setting === "string" ? setting : setting.level) === LEVEL_THAT_REFUSES)
      .map(([rule]) => `lint/${group}/${rule}`);
  });
}

function biomeConfiguration(): z.infer<typeof BiomeSchema> {
  return BiomeSchema.parse(JSON.parse(readFileSync(join(REPO_ROOT, BIOME_CONFIGURATION), "utf8")));
}

function filesHeldOffTheBareAnswer(): string[] {
  return biomeConfiguration()
    .plugins.filter(({ path }) => join(path) === PLUGIN_THAT_HOLDS_FEWER_FILES)
    .flatMap(({ includes }) => includes.flatMap((glob) => FILE_HELD_OFF_A_PLUGIN.exec(glob)?.[1] ?? []));
}

function filesRefusedByPluginAlone(plugin: string, files: readonly string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "boros-plugin-alone-"));
  try {
    writeFileSync(
      join(dir, BIOME_CONFIGURATION),
      JSON.stringify({ plugins: [join(REPO_ROOT, plugin)], linter: { rules: { preset: "none" } } }),
    );
    const run = spawnSync(
      BIOME_BIN,
      ["lint", `--config-path=${dir}`, "--reporter=json", "--max-diagnostics=none", ...files],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    const found = ReportSchema.parse(JSON.parse(run.stdout)).diagnostics;
    return [...new Set(found.map(({ location }) => location.path))].sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function rulesThatRefuse(): string[] {
  const biome = biomeConfiguration();
  const named = [
    biome.linter.rules,
    ...biome.overrides.flatMap((block) => (block.linter ? [block.linter.rules] : [])),
  ];
  const plugins = biome.plugins.map(
    ({ path }) => `boros/${RULE_NAMED_BY_A_PLUGIN_FILE.exec(path)?.[1] ?? path}`,
  );
  return [...new Set([...named.flatMap(rulesNamedToRefuse), ...plugins])].sort();
}

type Report = z.infer<typeof ReportSchema>;

function fixtureReport(): Report {
  const run = spawnSync(
    BIOME_BIN,
    [
      "lint",
      `--config-path=${FIXTURE_CONFIG_DIR}`,
      `--skip=${TYPED_RULE}`,
      `--skip=${CYCLE_RULE}`,
      "--reporter=json",
      "--max-diagnostics=none",
      FIXTURES_DIR,
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  return ReportSchema.parse(JSON.parse(run.stdout));
}

function reportedFindings(): string[] {
  return fixtureReport().diagnostics.map((diagnostic) => {
    const rule =
      diagnostic.category === PLUGIN_CATEGORY
        ? (PLUGIN_RULE_NAME.exec(diagnostic.message)?.[1] ?? diagnostic.message)
        : diagnostic.category;
    return `${diagnostic.location.path}:${diagnostic.location.start.line} ${rule}`;
  });
}

function categoriesUnderTheNormalConfiguration(files: Readonly<Record<string, string>>): string[] {
  const dir = mkdtempSync(join(REPO_ROOT, "tools", "verify", "linted-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const run = spawnSync(
      BIOME_BIN,
      ["lint", "--reporter=json", "--max-diagnostics=none", relative(REPO_ROOT, dir)],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    return ReportSchema.parse(JSON.parse(run.stdout)).diagnostics.map((found) => found.category);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the lint rules", () => {
  it("report exactly the lines that the fixtures mark, and nothing else", () => {
    expect(reportedFindings().sort()).toEqual(expectedFindings().sort());
  });

  it("refuse every line they report, since the lint command refuses a warning too", () => {
    const lint = PackageSchema.parse(JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")));
    expect(lint.scripts.lint.split(" ")).toContain(ERROR_ON_WARNINGS);
    const notRefusing = fixtureReport().diagnostics.filter(
      (diagnostic) => !REFUSING_SEVERITIES.includes(diagnostic.severity),
    );
    expect(notRefusing).toEqual([]);
  });

  it("have at least one marked line per rule, so no rule goes untested", () => {
    const tested = new Set(expectedFindings().map((finding) => finding.split(" ")[1]));
    expect([...tested].sort()).toEqual([
      "boros/no-ambient-randomness",
      "boros/no-clock-bound",
      "boros/no-fixed-wait",
      "boros/no-loose-number",
      "boros/no-swallowed-failure",
      "boros/no-type-assertion",
      "lint/complexity/noExcessiveCognitiveComplexity",
      "lint/complexity/noExcessiveLinesPerFunction",
      "lint/complexity/noUselessCatch",
      "lint/complexity/noUselessTernary",
      "lint/correctness/noUnusedImports",
      "lint/correctness/noUnusedVariables",
      "lint/style/noDefaultExport",
      "lint/style/noExcessiveLinesPerFile",
      "lint/style/noNonNullAssertion",
      "lint/style/noParameterAssign",
      "lint/style/noRestrictedGlobals",
      "lint/style/noRestrictedImports",
      "lint/style/useConst",
      "lint/style/useImportType",
      "lint/style/useNodejsImportProtocol",
      "lint/style/useSingleVarDeclarator",
      "lint/style/useTemplate",
      "lint/suspicious/noExplicitAny",
      "lint/suspicious/noFocusedTests",
      "lint/suspicious/noSkippedTests",
    ]);
  });

  it("include every rule that biome.json names at the level that refuses, and every plugin it runs", () => {
    const tested = new Set([
      ...expectedFindings().map((finding) => finding.split(" ")[1]),
      `lint/${TYPED_RULE}`,
      `lint/${CYCLE_RULE}`,
    ]);
    expect(rulesThatRefuse().filter((rule) => !tested.has(rule))).toEqual([]);
  });

  it("hold off the bare answer only files that still give one, and never more of them", () => {
    const heldOff = filesHeldOffTheBareAnswer();
    expect(heldOff.length).toBeGreaterThan(0);
    expect(heldOff.length).toBeLessThanOrEqual(MOST_FILES_HELD_OFF_THE_BARE_ANSWER);
    expect(filesRefusedByPluginAlone(PLUGIN_THAT_HOLDS_FEWER_FILES, heldOff)).toEqual([...heldOff].sort());
  });

  it("name in their README each file held off the bare answer, and no other", () => {
    const readme = readFileSync(join(REPO_ROOT, "lint-rules", "README.md"), "utf8");
    const listed = [...readme.matchAll(HELD_OFF_FILE_LISTED_IN_THE_README)].map(([, file]) => file);
    expect(listed.sort()).toEqual(filesHeldOffTheBareAnswer().sort());
  });

  it("report a promise that nobody waits for, such as an assertion that is not awaited", () => {
    expect(categoriesUnderTheNormalConfiguration({ "floating.test.ts": FLOATING_ASSERTION })).toEqual([
      `lint/${TYPED_RULE}`,
    ]);
  });

  it("refuse a cycle of imports of values, and let a cycle of type-only imports through", () => {
    const linted = categoriesUnderTheNormalConfiguration({
      "first.ts": FIRST_OF_A_VALUE_CYCLE,
      "second.ts": SECOND_OF_A_VALUE_CYCLE,
      "first-type.ts": FIRST_OF_A_TYPE_CYCLE,
      "second-type.ts": SECOND_OF_A_TYPE_CYCLE,
    });
    expect(linted).toEqual([`lint/${CYCLE_RULE}`, `lint/${CYCLE_RULE}`]);
  });
});
