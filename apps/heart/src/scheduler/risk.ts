import { type Card, PREY_SLUG, type Risk, type Settings } from "@boros/shared";
import picomatch from "picomatch";
import { staticPrefix } from "./scope";

const ORDER: Risk[] = ["low", "medium", "high"];

export function maxRisk(a: Risk, b: Risk): Risk {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b;
}

/** Whether `inner`'s segments start with all of `outer`'s (the same folder or one under it). */
function under(inner: string[], outer: string[]): boolean {
  return outer.length <= inner.length && outer.every((s, i) => inner[i] === s);
}

/**
 * The risk boros enforces. It can only be raised, never lowered (decision 10):
 * - the prey feeds every project, so each of its cards is high risk;
 * - a card whose write scope can touch one of the project's own protected patterns (`scope.projects[project]` in
 *   the settings, not the generic `scope.protected` list of manifests and lockfiles) is high risk.
 */
export function effectiveRisk(card: Card, projectSlug: string, settings: Pick<Settings, "scope">): Risk {
  if (projectSlug === PREY_SLUG) return "high";
  const patterns = settings.scope.projects[projectSlug] ?? [];
  if (patterns.length === 0) return card.risk;
  const sensitive = patterns.map((p) => ({
    match: picomatch(p, { dot: true }),
    prefix: staticPrefix(p),
  }));
  const touches = card.writeScope.some((scope) => {
    const glob = scope.includes(":") ? scope.slice(scope.indexOf(":") + 1) : scope;
    const prefix = staticPrefix(glob);
    // The scope may write anywhere under its prefix: sensitive if a sensitive pattern lives under it, or the
    // prefix itself is a sensitive path.
    return sensitive.some((s) => under(s.prefix, prefix) || s.match(prefix.join("/")));
  });
  return touches ? "high" : card.risk;
}

/** Legacy risk list for protected scope grants only. Merge approval uses irreversibleKind. */
export function needsApproval(risk: Risk, approvalRisks: Risk[]): boolean {
  return approvalRisks.includes(risk);
}

/**
 * The irreversible steps that wait for the user (boros#156): a change to boros's Constitution, a data deletion,
 * spending money and publishing outside the project. Nothing else waits for them, whatever its risk.
 */
export type IrreversibleKind = "constitution" | "data-deletion" | "spending" | "publishing";

/** The Constitution every boros session is bound by: changing it is the user's decision. */
export const CONSTITUTION_FILE = "brain/constitution.md";

/** What a card or an action is about to do. */
export interface Step {
  /** The files it writes: a card's changed files, or its write scope while they are unknown (globs allowed). */
  files: readonly string[];
  /** What it says it does: a card's title and acceptance criteria, an action's name and reason. */
  text: readonly string[];
}

/** Require an action and its target. Merely listing the four kinds in a policy is not an instruction. */
const SHOWS: readonly { kind: Exclude<IrreversibleKind, "constitution">; shows: RegExp }[] = [
  {
    kind: "data-deletion",
    shows:
      /\b(delete|deletes|drop|truncate|wipe|purge|erase|destroy)\b.{0,40}\b(data|databases?|tables?|columns?|rows?|records?|backups?|accounts?|users?|buckets?|volumes?)\b|\bdestructive (data )?migration\b/i,
  },
  {
    kind: "spending",
    shows:
      /\b(spend|spends|pay|pays|purchase|buy|subscribe)\b.{0,40}([$€£]\s?\d|\b(money|usd|eur|dollars?|subscription|plan|licen[cs]es?|credits|domain)\b)/i,
  },
  {
    kind: "publishing",
    shows:
      /\bpublish(es)?\b.{0,60}\b(outside|externally|packages?|releases?|registry|npm|crates?|pypi|stores?|site|website|production|publicly)\b|\b(npm|pnpm|yarn|cargo|gem) publish\b|\bdeploy to production\b/i,
  },
];

/** Only negation or explanation before the verb can disqualify it ("delete records without a backup"). */
const MENTION =
  /\b(never|not|no|without|nor|don't|doesn't|won't|cannot|prevent|avoid|forbid|document|explain|test|mock|simulate|how to)\b/i;
const SIMULATED = /\b(dry[ -]run|locally|local registry|mock registry)\b/i;

/** Whether a file pattern can write `file`: the file itself, or a glob that matches it. */
function writes(pattern: string, file: string): boolean {
  const glob = pattern.includes(":") ? pattern.slice(pattern.indexOf(":") + 1) : pattern;
  return glob === file || picomatch(glob, { dot: true })(file);
}

/**
 * Which irreversible kind a card or an action is (boros#156), or null for any other step. Only a step of one of
 * these kinds waits for the user; every other one goes on without them, whatever its risk level. Pure.
 */
export function irreversibleKind(step: Step): IrreversibleKind | null {
  if (step.files.some((f) => writes(f, CONSTITUTION_FILE))) return "constitution";
  const clauses = step.text.flatMap((t) => t.split(/[.;\n]|\bbut\b|,\s*and\b/i));
  for (const { kind, shows } of SHOWS) {
    for (const clause of clauses) {
      const match = shows.exec(clause);
      if (match && !MENTION.test(clause.slice(0, match.index)) && !SIMULATED.test(clause)) return kind;
    }
  }
  return null;
}

/** A card's step: the files it changed (its write scope while they are unknown), its title, description and criteria. */
export function cardStep(
  card: Pick<Card, "title" | "description" | "acceptance" | "writeScope">,
  changed?: string[],
): Step {
  return {
    files: changed ?? card.writeScope,
    text: [card.title, card.description ?? "", ...card.acceptance],
  };
}

/** Why a step of this kind waits for the user, as the approval request says it. */
export function irreversibleReason(kind: IrreversibleKind): string {
  switch (kind) {
    case "constitution":
      return `it changes the Constitution (${CONSTITUTION_FILE})`;
    case "data-deletion":
      return "it deletes data";
    case "spending":
      return "it spends money";
    case "publishing":
      return "it publishes outside the project";
  }
}
