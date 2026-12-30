import { z } from "zod";
import { contentRisksSchemaOf, contentRuleSchemaOf, describeContentRisk } from "./content-risk.ts";
import { describeWhyChangeIsLarge } from "./large-change.ts";
import { isInPatterns, MAX_PATH_CHARS, PathPatternSchema } from "./path-pattern.ts";

/**
 * How much proof a change needs before it enters the trunk. T0 is text nobody runs. T1 is ordinary
 * code. T2 is what runs with authority or reaches other machines: pipelines, dependencies,
 * migrations. T3 is what cannot be undone or holds secrets.
 */
export const TierSchema = z.enum(["T0", "T1", "T2", "T3"]);
export type Tier = z.infer<typeof TierSchema>;

const ORDER: readonly Tier[] = TierSchema.options;
const HIGHEST: Tier = "T3";

/** A path of a repository is short. A longer one is not listed, and counts among the omitted. */
export const MAX_CHANGED_PATH_CHARS = MAX_PATH_CHARS;

/** A change of more files than this is not listed whole. What is left out counts among the omitted. */
export const MAX_CHANGED_PATHS = 5_000;

const MAX_RULES = 50;
const MAX_PATTERNS = 50;

const MIN_LARGE_CHANGE_LINES = 1;

/** Past this a change is too large to be read as one thing, and a review reads it all. */
const DEFAULT_LARGE_CHANGE_LINES = 400;
const MAX_LARGE_CHANGE_LINES = 100_000;

const PathSchema = z.string().min(1).max(MAX_PATH_CHARS);

/** What a run changed in its stream, compared with the trunk. */
export const ChangeSchema = z
  .object({
    paths: z.array(PathSchema).max(MAX_CHANGED_PATHS),
    /** How many more files it touches that `paths` does not name: there were too many, or a name was too long. */
    omitted: z.number().int().nonnegative().optional(),
    lines: z.number().int().nonnegative(),
    filesWithUncountedLines: z.number().int().nonnegative().optional(),
    /**
     * The paths it took something away from: lines that were there are gone, or the whole file is.
     * Left out by whoever cannot tell, and then no file is taken to have lost anything.
     */
    tookFrom: z.array(PathSchema).max(MAX_CHANGED_PATHS).optional(),
    /**
     * The paths among them that a gate of the project runs by name. Such a file is a check of the
     * project whatever it is called, so a change to it changes what judges the change.
     */
    runByGates: z.array(PathSchema).max(MAX_CHANGED_PATHS).optional(),
    trunkTests: z
      .object({
        failing: z.array(PathSchema).max(MAX_CHANGED_PATHS),
        unrunnable: z.array(PathSchema).max(MAX_CHANGED_PATHS),
      })
      .readonly()
      .optional(),
    contentRisks: contentRisksSchemaOf(PathSchema).optional(),
  })
  .readonly();
export type Change = z.infer<typeof ChangeSchema>;

/** A reviewer reads this many names. A change that touches more of its judges than this is told by the first ones. */
export const MAX_NAMED_JUDGES = 100;

/**
 * What of its own judges a change touches: `checks` are the files it changed that decide how a
 * change is checked or tell an agent how to work, and `tests` are the tests it took something from.
 */
export const JudgesSchema = z.object({
  checks: z.array(PathSchema).max(MAX_NAMED_JUDGES),
  tests: z.array(PathSchema).max(MAX_NAMED_JUDGES),
});
export type Judges = z.infer<typeof JudgesSchema>;

const RuleSchema = z.strictObject({
  paths: z.array(PathPatternSchema).min(1).max(MAX_PATTERNS),
  tier: TierSchema,
});

/**
 * The rules that apply when the owner writes none. They name what is risky in any repository,
 * whatever its language, and leave the rest at T1.
 */
const DEFAULT_RULES: z.infer<typeof RuleSchema>[] = [
  { tier: "T0", paths: ["*.md", "*.mdx", "*.txt", "docs/**", "LICENSE*"] },
  {
    tier: "T2",
    paths: [
      ".github/**",
      ".gitlab-ci.yml",
      ".circleci/**",
      ".husky/**",
      "Dockerfile*",
      "docker-compose*.yml",
      "package.json",
      "pnpm-lock.yaml",
      "package-lock.json",
      "yarn.lock",
      "requirements*.txt",
      "pyproject.toml",
      "go.mod",
      "Cargo.toml",
      "*.sql",
      "**/migrations/**",
    ],
  },
  { tier: "T3", paths: [".env*", "*.pem", "*.key", "**/secrets/**", "**/terraform/**", "infra/**"] },
];

/**
 * What decides how a change is checked, or tells an agent how to work, in any repository whatever
 * its language: the pipelines and the hooks, the files that hold the commands of a project, the
 * configuration of the tools that check, the settings of the gates, what tells git which files are
 * text, the guides and texts for agents, and the settings that their sessions load.
 */
const DEFAULT_JUDGE_PATHS = [
  ".github/**",
  ".gitlab-ci.yml",
  ".circleci/**",
  ".husky/**",
  ".pre-commit-config.yaml",
  "lefthook.y*ml",
  "package.json",
  "Makefile",
  "justfile",
  "Taskfile.y*ml",
  "pyproject.toml",
  "tox.ini",
  "setup.cfg",
  "noxfile.py",
  "conftest.py",
  "biome.json*",
  ".eslintrc*",
  "eslint.config.*",
  ".prettierrc*",
  "tsconfig*.json",
  "vitest.config.*",
  "vitest.workspace.*",
  "jest.config.*",
  "playwright.config.*",
  "cypress.config.*",
  "pytest.ini",
  ".flake8",
  "ruff.toml",
  ".ruff.toml",
  "mypy.ini",
  ".golangci.y*ml",
  ".rubocop.yml",
  "phpunit.xml*",
  "codecov.y*ml",
  ".coveragerc",
  "sonar-project.properties",
  "mutation.json",
  ".gitattributes",
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".claude/**",
  ".codex/**",
  ".cursor/**",
  ".cursorrules",
  ".mcp.json",
  ".vscode/**",
  "packages/cli/skills/**",
];

/** Where tests live, by the names that the usual tools look for. */
const DEFAULT_TEST_PATHS = [
  "*.test.*",
  "*.spec.*",
  "*_test.*",
  "test_*.py",
  "*Test.java",
  "*Tests.cs",
  "*_spec.rb",
  "**/test/**",
  "**/tests/**",
  "**/__tests__/**",
  "**/spec/**",
  "**/__snapshots__/**",
  "**/kept-log/**",
];

/**
 * What judges a change, and how much proof a change needs when it touches that. The gates and the
 * review are only as good as the files that tell them what to check, and a change that could
 * rewrite those in silence would be judging itself.
 */
const JudgesRuleSchema = z.strictObject({
  /**
   * A change to what decides how a change is checked, or to what tells an agent how to work, is at
   * least of this tier, so that someone else reads it.
   */
  tier: TierSchema.default("T2"),
  /**
   * A change that takes lines away from a test is at least of this tier. It is a tier of its own
   * because honest work edits a test far more often than it edits a check: a line of a test that
   * was changed counts as taken away, also when it is the line that brings in a new name. An owner
   * may so have every such change read, and keep a change to the checks out of the trunk until let in.
   */
  testsTier: TierSchema.default("T2"),
  trunkTestsTier: TierSchema.default("T2"),
  /** What decides how a change is checked, or tells an agent how to work. Any change to these counts. */
  paths: z.array(PathPatternSchema).max(MAX_PATTERNS).default(DEFAULT_JUDGE_PATHS),
  /** The tests. Adding to them judges more, so only a change that takes something away from them counts. */
  tests: z.array(PathPatternSchema).max(MAX_PATTERNS).default(DEFAULT_TEST_PATHS),
});

const ContentRuleSchema = contentRuleSchemaOf(TierSchema);

export const RiskSchema = z
  .strictObject({
    /** The tier of a path that no rule names. */
    otherwise: TierSchema.default("T1"),
    /** A path takes the highest tier among the rules that match it. */
    rules: z.array(RuleSchema).max(MAX_RULES).default(DEFAULT_RULES),
    /** A change of more lines than this is at least T2, whatever it touches. */
    largeChangeLines: z
      .number()
      .int()
      .min(MIN_LARGE_CHANGE_LINES)
      .max(MAX_LARGE_CHANGE_LINES)
      .default(DEFAULT_LARGE_CHANGE_LINES),
    /**
     * The highest tier that boros takes into the trunk by itself, for a request that names none.
     * Above it the stream ends parked, with its work kept on its branch.
     */
    autonomy: TierSchema.default("T2"),
    judges: JudgesRuleSchema.default(JudgesRuleSchema.parse({})),
    content: ContentRuleSchema.default(ContentRuleSchema.parse({})),
  })
  .readonly();
export type Risk = z.infer<typeof RiskSchema>;

export function isAtLeast(tier: Tier, floor: Tier): boolean {
  return ORDER.indexOf(tier) >= ORDER.indexOf(floor);
}

function higher(left: Tier, right: Tier): Tier {
  return isAtLeast(left, right) ? left : right;
}

/** The tier of one path: the highest among the rules that match it, or the tier of the rest. */
export function tierOfPath(path: string, risk: Risk): Tier {
  const matching = risk.rules.filter((rule) => isInPatterns(rule.paths, path)).map((rule) => rule.tier);
  return matching.length === 0 ? risk.otherwise : matching.reduce(higher);
}

export type Assessment = {
  readonly tier: Tier;
  readonly because: string;
  /** What of its own judges the change touches. Absent when it touches none. */
  readonly judges?: Judges;
};

/**
 * What of its own judges a change touches, named up to what a reviewer reads. Nothing when it
 * touches none: most changes add code and tests, and take nothing away from what checks them.
 */
function judgesOf(change: Change, risk: Risk): Judges | undefined {
  const runByGates = new Set(change.runByGates ?? []);
  const checks = change.paths.filter((path) => runByGates.has(path) || isInPatterns(risk.judges.paths, path));
  const tests = (change.tookFrom ?? []).filter((path) => isInPatterns(risk.judges.tests, path));
  if (checks.length === 0 && tests.length === 0) return undefined;
  return { checks: checks.slice(0, MAX_NAMED_JUDGES), tests: tests.slice(0, MAX_NAMED_JUDGES) };
}

/**
 * The tier that touching its judges asks of a change, and why, by the first of the judges that ask
 * the most. A check and a test ask each for the tier of its kind, and the higher of the two holds.
 */
function askedBy(judges: Judges, rule: Risk["judges"]): { tier: Tier; because: string } {
  const [check] = judges.checks;
  const [test] = judges.tests;
  const forTests = {
    tier: rule.testsTier,
    because: `${test ?? "A test"} is a test, and the change takes lines away from it.`,
  };
  if (check === undefined) return forTests;
  const forChecks = { tier: rule.tier, because: `${check} decides how a change is judged.` };
  return test !== undefined && !isAtLeast(forChecks.tier, forTests.tier) ? forTests : forChecks;
}

/** How many files a change touches, named or not. */
export function filesOf(change: Change): number {
  return change.paths.length + (change.omitted ?? 0);
}

export function assess(change: Change, risk: Risk): Assessment {
  const assessed = assessWithoutContentRisks(change, risk);
  const counted = change.contentRisks?.find(({ kind }) => risk.content.kinds.includes(kind));
  if (counted === undefined) return assessed;
  const tier = higher(assessed.tier, risk.content.tier);
  return { ...assessed, tier, because: describeContentRisk(counted) };
}

function assessWithoutContentRisks(change: Change, risk: Risk): Assessment {
  const assessed = assessWithoutTrunkTests(change, risk);
  const isEveryFileNamed = filesOf(change) === change.paths.length;
  const measured = isEveryFileNamed ? describeFirstTrunkTestNotPassing(change) : undefined;
  if (measured === undefined) return assessed;
  if (isAtLeast(assessed.tier, risk.judges.trunkTestsTier)) return assessed;
  return { ...assessed, tier: risk.judges.trunkTestsTier, because: measured };
}

function describeFirstTrunkTestNotPassing(change: Change): string | undefined {
  const [failing] = change.trunkTests?.failing ?? [];
  if (failing !== undefined) return `The trunk's version of ${failing} fails on the code of the change.`;
  const [unrunnable] = change.trunkTests?.unrunnable ?? [];
  if (unrunnable === undefined) return undefined;
  return `The trunk's version of ${unrunnable} could not run on the code of the change.`;
}

function assessWithoutTrunkTests(change: Change, risk: Risk): Assessment {
  const byPaths = assessPaths(change, risk);
  const judges = (change.omitted ?? 0) > 0 ? undefined : judgesOf(change, risk);
  if (!judges) return byPaths;
  const asked = askedBy(judges, risk.judges);
  if (isAtLeast(byPaths.tier, asked.tier)) return { ...byPaths, judges };
  return { ...asked, judges };
}

function assessPaths(change: Change, risk: Risk): Assessment {
  const omitted = change.omitted ?? 0;
  if (omitted > 0) {
    const because = `It changes ${omitted} files that could not be listed, so nothing says they are safe.`;
    return { tier: HIGHEST, because };
  }
  let tier: Tier = "T0";
  let because = "It changes no file.";
  for (const path of change.paths) {
    const ofPath = tierOfPath(path, risk);
    if (because === "It changes no file." || !isAtLeast(tier, ofPath)) because = `${path} is ${ofPath}.`;
    tier = higher(tier, ofPath);
  }
  if (isAtLeast(tier, "T2")) return { tier, because };
  const whyLarge = describeWhyChangeIsLarge(change, risk.largeChangeLines);
  return whyLarge === undefined ? { tier, because } : { tier: "T2", because: whyLarge };
}
