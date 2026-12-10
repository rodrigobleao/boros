import { BOROS_SLUG, type Project } from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import { extractCase } from "../evals/extract";
import { seedSuite } from "../evals/seed";

export const EVAL_CASES_USAGE = [
  `boros eval extract <card> [project]  make an eval case of a merged card (project: ${BOROS_SLUG})`,
  "boros eval seed [project]            make 15 to 30 cases of merged cards, with hold-out and smoke subsets",
].join("\n");

export type EvalCasesCommand =
  | { verb: "extract"; card: string; project: string }
  | { verb: "seed"; project: string };

const CARD_ID = /^[A-Z][A-Z0-9]*-\d+$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** `boros eval extract|seed …` arguments (after `eval`), or null when they are incomplete or unknown. */
export function parseEvalCaseArgs(args: string[]): EvalCasesCommand | null {
  const [verb, ...rest] = args;
  if (verb === "extract") {
    const [card, project = BOROS_SLUG, ...more] = rest;
    if (!card || !CARD_ID.test(card) || !SLUG.test(project) || more.length > 0) return null;
    return { verb, card, project };
  }
  if (verb === "seed") {
    const [project = BOROS_SLUG, ...more] = rest;
    return SLUG.test(project) && more.length === 0 ? { verb, project } : null;
  }
  return null;
}

export interface EvalCasesDeps {
  project: (slug: string) => Project;
  backend: CardsBackend;
  /** The setting evals.dir. */
  evalsDir: string;
}

/** Run the command and return what to print. */
export async function runEvalCases(deps: EvalCasesDeps, command: EvalCasesCommand): Promise<string> {
  const source = {
    project: deps.project(command.project),
    backend: deps.backend,
    evalsDir: deps.evalsDir,
  };
  if (command.verb === "extract") {
    const c = await extractCase(source, command.card);
    return `${c.id}: case added (base ${c.base.slice(0, 7)}, ${c.hiddenTests.length} hidden test file(s), ${c.expectedFiles.length} expected file(s))`;
  }
  const { cases, skipped } = await seedSuite(source);
  const holdout = cases.filter((c) => c.holdout).length;
  const smoke = cases.filter((c) => c.smoke).length;
  return [
    `seeded ${cases.length} cases (${holdout} holdout, ${smoke} smoke)`,
    ...cases.map((c) => `  ${c.id}${c.holdout ? "  holdout" : ""}${c.smoke ? "  smoke" : ""}  ${c.title}`),
    ...skipped.map((s) => `  skipped ${s.card}: ${s.reason}`),
  ].join("\n");
}
