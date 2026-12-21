import { z } from "zod";
import { matchesAny } from "../shared/glob.ts";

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
export const MAX_CHANGED_PATH_CHARS = 400;
const MAX_PATH_CHARS = MAX_CHANGED_PATH_CHARS;

/** A change of more files than this is not listed whole. What is left out counts among the omitted. */
export const MAX_CHANGED_PATHS = 5_000;

const MAX_RULES = 50;
const MAX_PATTERNS = 50;

const MIN_LARGE_CHANGE_LINES = 1;

/** Past this a change is too large to be read as one thing, and a review reads it all. */
const DEFAULT_LARGE_CHANGE_LINES = 400;
const MAX_LARGE_CHANGE_LINES = 100_000;

/** What a run changed in its stream, compared with the trunk. */
export const ChangeSchema = z
  .object({
    paths: z.array(z.string().min(1).max(MAX_PATH_CHARS)).max(MAX_CHANGED_PATHS),
    /** How many more files it touches that `paths` does not name: there were too many, or a name was too long. */
    omitted: z.number().int().nonnegative().optional(),
    lines: z.number().int().nonnegative(),
  })
  .readonly();
export type Change = z.infer<typeof ChangeSchema>;

const RuleSchema = z.strictObject({
  paths: z.array(z.string().min(1).max(MAX_PATH_CHARS)).min(1).max(MAX_PATTERNS),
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
    /** The highest tier that boros takes into the trunk by itself. Above it, the work is done and waits. */
    autonomy: TierSchema.default("T2"),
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
function tierOfPath(path: string, risk: Risk): Tier {
  const matching = risk.rules.filter((rule) => matchesAny(rule.paths, path)).map((rule) => rule.tier);
  return matching.length === 0 ? risk.otherwise : matching.reduce(higher);
}

export type Assessment = {
  readonly tier: Tier;
  /** What set the tier, in words for whoever reads why a change was reviewed or held. */
  readonly because: string;
};

/** How many files a change touches, named or not. */
export function filesOf(change: Change): number {
  return change.paths.length + (change.omitted ?? 0);
}

/**
 * The tier of a change: that of its riskiest path, raised to T2 when the change is large. A change
 * that touches nothing is T0. A change with files that are not named is of the highest tier: a file
 * that nobody named cannot be known to be safe.
 */
export function assess(change: Change, risk: Risk): Assessment {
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
  if (change.lines > risk.largeChangeLines && !isAtLeast(tier, "T2")) {
    return { tier: "T2", because: `It changes ${change.lines} lines, more than ${risk.largeChangeLines}.` };
  }
  return { tier, because };
}
