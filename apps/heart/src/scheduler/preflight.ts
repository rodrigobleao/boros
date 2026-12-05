import type { Card } from "@boros/shared";
import { anyOverlap } from "./scope";
import { orderReady, scopesOf } from "./select";

/** Something that keeps a card from ever starting: eat refuses to begin until it is fixed. */
export type PreflightProblem =
  | { kind: "cycle"; cards: string[] }
  | { kind: "missing_dependency"; card: string; dependsOn: string; status: "cancelled" | "unknown" }
  | { kind: "orphan_contract"; card: string; contract: string };

/** Two Ready cards that will run one after the other, in queue order, because their write scopes overlap. */
export interface PreflightWarning {
  kind: "scope_overlap";
  /** In queue order: the first runs first. */
  cards: [string, string];
}

export interface Preflight {
  problems: PreflightProblem[];
  warnings: PreflightWarning[];
}

const finished = (c: Card): boolean => c.status === "done" || c.status === "cancelled";

/**
 * Checks a project's queue before eating: dependency cycles, dependencies on cancelled or unknown cards and
 * consumed contracts nobody produces are problems; Ready cards with overlapping write scopes and no dependency
 * path between them are warnings. Pure: no tokens, no network.
 */
export function preflight(cards: Card[]): Preflight {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const open = cards.filter((c) => !finished(c));
  const problems: PreflightProblem[] = [...cycles(open)];

  for (const card of open) {
    for (const dep of card.dependsOn) {
      const target = byId.get(dep);
      if (!target)
        problems.push({ kind: "missing_dependency", card: card.id, dependsOn: dep, status: "unknown" });
      else if (target.status === "cancelled")
        problems.push({ kind: "missing_dependency", card: card.id, dependsOn: dep, status: "cancelled" });
    }
  }

  const produced = new Set(cards.filter((c) => c.status !== "cancelled").flatMap((c) => c.produces));
  for (const card of open) {
    for (const contract of card.consumes) {
      if (!produced.has(contract)) problems.push({ kind: "orphan_contract", card: card.id, contract });
    }
  }

  return { problems, warnings: overlaps(cards, byId) };
}

/** Each dependency cycle among the open cards, once, as the ids along it. */
function cycles(open: Card[]): Array<{ kind: "cycle"; cards: string[] }> {
  const byId = new Map(open.map((c) => [c.id, c]));
  const state = new Map<string, "visiting" | "visited">();
  const found: Array<{ kind: "cycle"; cards: string[] }> = [];
  const path: string[] = [];
  const visit = (id: string): void => {
    state.set(id, "visiting");
    path.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dep)) continue;
      const s = state.get(dep);
      if (s === "visiting") found.push({ kind: "cycle", cards: path.slice(path.indexOf(dep)) });
      else if (s === undefined) visit(dep);
    }
    path.pop();
    state.set(id, "visited");
  };
  for (const c of open) if (!state.has(c.id)) visit(c.id);
  return found;
}

/** Whether `from` depends on `to`, directly or transitively. */
function dependsOnPath(from: string, to: string, byId: Map<string, Card>): boolean {
  const seen = new Set<string>();
  const stack = [...(byId.get(from)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(byId.get(id)?.dependsOn ?? []));
  }
  return false;
}

function overlaps(cards: Card[], byId: Map<string, Card>): PreflightWarning[] {
  const queue = orderReady(
    cards.filter((c) => c.status === "ready"),
    cards,
  );
  const warnings: PreflightWarning[] = [];
  for (let i = 0; i < queue.length; i++) {
    for (let j = i + 1; j < queue.length; j++) {
      const a = queue[i] as Card;
      const b = queue[j] as Card;
      if (!anyOverlap(scopesOf(a), scopesOf(b))) continue;
      if (dependsOnPath(a.id, b.id, byId) || dependsOnPath(b.id, a.id, byId)) continue;
      warnings.push({ kind: "scope_overlap", cards: [a.id, b.id] });
    }
  }
  return warnings;
}

function describeProblem(x: PreflightProblem): string {
  if (x.kind === "cycle") return `dependency cycle: ${[...x.cards, x.cards[0]].join(" → ")}`;
  if (x.kind === "orphan_contract")
    return `${x.card} consumes ${x.contract}, which no unfinished or done card produces`;
  return x.status === "cancelled"
    ? `${x.card} depends on ${x.dependsOn}, which is cancelled`
    : `${x.card} depends on ${x.dependsOn}, which is not a card of this project`;
}

/** One line per problem or warning, naming the cards, for the eat reply. */
export function describePreflight(p: Preflight): { problems: string[]; warnings: string[] } {
  return {
    problems: p.problems.map(describeProblem),
    warnings: p.warnings.map(
      (w) =>
        `${w.cards[0]} and ${w.cards[1]} overlap in write scope: they will run one after the other (${w.cards[0]} first)`,
    ),
  };
}
