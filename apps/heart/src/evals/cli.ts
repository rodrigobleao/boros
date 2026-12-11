import { BOROS_SLUG, type Card } from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { Db } from "../db/database";
import type { EvalSelection } from "./case";
import {
  caseFromProblem,
  conversionComment,
  isHeartFailureCard,
  type ProblemCaseDeps,
} from "./from-problems";
import type { SuiteResult } from "./store";

export const EVAL_USAGE =
  "boros eval run --smoke | --full | --case <id> [--tuning]  run the eval suite; --tuning skips hold-out cases";

/** `boros eval run …` arguments (after `eval`), or null when they are incomplete or unknown. */
export function parseEvalArgs(args: string[]): { selection: EvalSelection; tuning: boolean } | null {
  const [verb, ...rest] = args;
  if (verb !== "run") return null;
  let selection: EvalSelection | null = null;
  let tuning = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    let next: EvalSelection | null = null;
    if (arg === "--tuning") {
      if (tuning) return null;
      tuning = true;
      continue;
    }
    if (arg === "--smoke") next = { kind: "smoke" };
    else if (arg === "--full") next = { kind: "full" };
    else if (arg === "--case") {
      const id = rest[++i];
      if (!id || id.startsWith("--")) return null;
      next = { kind: "case", id };
    }
    if (!next || selection) return null;
    selection = next;
  }
  return selection ? { selection, tuning } : null;
}

export const FROM_PROBLEM_USAGE =
  "boros eval from-problem <card> [project]  make an eval case of a merged card the heart filed (project: boros)";

/** `boros eval from-problem …` arguments (after `eval`), or null when they are incomplete or unknown. */
export function parseFromProblemArgs(args: string[]): { card: string; project: string } | null {
  const [verb, card, project = BOROS_SLUG, ...more] = args;
  if (verb !== "from-problem" || more.length > 0) return null;
  if (!card || !/^[A-Z][A-Z0-9]*-\d+$/.test(card) || !/^[a-z0-9][a-z0-9-]*$/.test(project)) return null;
  return { card, project };
}

/**
 * Run the conversion of one already merged card the heart filed, as the heart does after a merge; the outcome is
 * also posted on the card's issue. Returns what to print, and whether a case was added.
 */
export async function runFromProblem(
  deps: ProblemCaseDeps & { backend: CardsBackend; db: Db },
  cardId: string,
): Promise<{ ok: boolean; text: string }> {
  const card: Card | undefined = (await deps.backend.listCards(deps.project)).find((c) => c.id === cardId);
  const refused = (reason: string) => ({ ok: false, text: `${cardId}: no eval case: ${reason}` });
  if (!card) return refused(`project ${deps.project.slug} has no such card`);
  if (!isHeartFailureCard(deps.db, card))
    return refused("the heart did not file it for a failure of its own");
  const result = await caseFromProblem(deps, card);
  await deps.backend.comment(deps.project, card, conversionComment(result));
  return result.kind === "added"
    ? { ok: true, text: `${result.caseId}: case added (holdout: ${result.holdout ? "yes" : "no"})` }
    : refused(result.reason);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Per-case pass@1 and pass^k, then the suite's. */
export function formatSuite(r: SuiteResult): string {
  const width = Math.max(4, ...r.cases.map((c) => c.id.length));
  const lines = r.cases.map((c) => {
    const passed = c.attempts.filter((a) => a.passed).length;
    return `${c.id.padEnd(width)}  pass@1 ${c.passAt1}  pass^${r.k} ${c.passHatK}  (${passed}/${c.attempts.length} attempts passed)`;
  });
  return [
    `eval ${r.selection}${r.tuning ? " (tuning)" : ""} · brain ${r.brainVersion} · ${r.runtime} ${r.model} · k=${r.k}`,
    ...lines,
    `${"suite".padEnd(width)}  pass@1 ${pct(r.passAt1)}  pass^${r.k} ${pct(r.passHatK)}  (${r.cases.length} cases)`,
  ].join("\n");
}
