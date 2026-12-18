import { Card, type LoggedEvent } from "@boros/shared";
import picomatch from "picomatch";
import { isAdr } from "../docscope/adr";
import type { Heart } from "../heart";
import { RETRIES } from "../pipeline/recovery";
import { protectedPatterns } from "../pipeline/scope-widening";
import { parseScope } from "../scheduler/scope";
import { registerHeartModule } from "./registry";

/** Name of the event consumer that reconciles a blocked card's criteria with its write scope. */
export const CRITERIA_CONSUMER = "criteria-reconcile";

/** kv prefix of what the reconciler already did: one entry per event, and one per escalated finding. */
const DONE = "criteria-reconcile.done.";
const PENDING = "criteria-reconcile.pending.";
const ESCALATED = "criteria-reconcile.escalated.";

/**
 * Paths no reconciliation may add to a write scope, on top of the project's protected patterns: the Constitution and
 * the rest of the brain's rules, the sandbox, the settings schema and the lessons. An ADR is protected too (the
 * reconciler cannot tell an accepted one from a proposal).
 */
const NEVER_RECONCILED = [
  "brain/constitution*",
  "brain/**/constitution*",
  "apps/heart/src/sandbox/**",
  "packages/shared/src/settings.ts",
  "packages/shared/src/settings/**",
  ".claude/rules/lessons/**",
];

/** A path-like token of a criterion. */
const PATH_TOKEN = /(?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]+/g;

/** Whether a path is a test file by its name or its folder. */
export function isTestPath(path: string): boolean {
  const name = path.split("/").pop() ?? path;
  if (/(\.|_)(test|spec)\.[A-Za-z0-9]+$/.test(name) || /^test_.+\.py$/.test(name)) return true;
  return path.split("/").some((s) => s === "__tests__" || s === "tests");
}

/** The test paths a criterion names, in order. */
export function testPathsOf(criterion: string): string[] {
  const found = criterion.match(PATH_TOKEN) ?? [];
  return [...new Set(found.map((p) => p.replace(/^\.\//, "")).filter(isTestPath))];
}

function covered(path: string, scope: readonly string[], repo: string): boolean {
  return scope.some((entry) => {
    const s = parseScope(entry, repo);
    return s.repo === repo && picomatch(s.glob, { dot: true })(path);
  });
}

// ---------- contradictions ----------

const NEGATIONS = new Set(["not", "never", "no", "cannot", "without", "neither", "nor", "isn't", "doesn't"]);
/** A word of the opposite meaning: its canonical word and whether it flips the outcome. */
const OPPOSITES = new Map<string, [string, boolean]>(
  Object.entries({
    accepts: ["accepts", false],
    rejects: ["accepts", true],
    allows: ["allows", false],
    denies: ["allows", true],
    refuses: ["allows", true],
    passes: ["passes", false],
    fails: ["passes", true],
    adds: ["adds", false],
    removes: ["adds", true],
    enables: ["enables", false],
    disables: ["enables", true],
    creates: ["creates", false],
    deletes: ["creates", true],
  } satisfies Record<string, [string, boolean]>),
);
const STOP = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "does",
  "do",
  "then",
  "given",
  "when",
  "it",
  "its",
  "to",
]);

/** What a criterion asserts: the words of its behaviour, and whether it asserts the outcome or its opposite. */
function assertion(text: string): { key: string; positive: boolean } {
  const words = text
    .toLowerCase()
    .replace(/n't\b/g, " not")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  let flips = 0;
  const kept = new Set<string>();
  for (const w of words) {
    if (NEGATIONS.has(w)) flips += 1;
    else if (OPPOSITES.has(w)) {
      const [canonical, flip] = OPPOSITES.get(w) ?? [w, false];
      if (flip) flips += 1;
      kept.add(canonical);
    } else if (!STOP.has(w)) kept.add(w);
  }
  return { key: [...kept].sort().join(" "), positive: flips % 2 === 0 };
}

/** Two criteria that assert opposite outcomes of the same behaviour, or null. */
export function findContradiction(criteria: readonly string[]): [string, string] | null {
  const parsed = criteria.map((c) => ({ c, ...assertion(c) }));
  for (let i = 0; i < parsed.length; i++)
    for (let j = i + 1; j < parsed.length; j++) {
      const a = parsed[i];
      const b = parsed[j];
      if (a && b && a.key.split(" ").length >= 3 && a.key === b.key && a.positive !== b.positive)
        return [a.c, b.c];
    }
  return null;
}

// ---------- the analysis ----------

export type Reconciliation =
  | { kind: "none" }
  | {
      kind: "extend";
      path: string;
      criterion: string;
      scopeBefore: string[];
      scopeAfter: string[];
    }
  | { kind: "conflict"; criteria: [string, string] }
  | { kind: "protected"; path: string; criterion: string; protectedBy: string };

/** Decide what, if anything, the criteria of a blocked card ask of its write scope. Pure. */
export function reconcile(
  card: Pick<Card, "acceptance" | "writeScope" | "repo">,
  protectedBy: readonly string[],
): Reconciliation {
  const conflict = findContradiction(card.acceptance);
  if (conflict) return { kind: "conflict", criteria: conflict };
  const patterns = [...protectedBy, ...NEVER_RECONCILED].map((p) => ({
    p,
    match: picomatch(p, { dot: true }),
  }));
  for (const criterion of card.acceptance)
    for (const path of testPathsOf(criterion)) {
      if (covered(path, card.writeScope, card.repo)) continue;
      const hit = isAdr(path) ? "an ADR" : patterns.find((m) => m.match(path))?.p;
      if (hit) return { kind: "protected", path, criterion, protectedBy: hit };
      return {
        kind: "extend",
        path,
        criterion,
        scopeBefore: [...card.writeScope],
        scopeAfter: [...card.writeScope, path],
      };
    }
  return { kind: "none" };
}

const quote = (text: string): string => text.replace(/\n+/g, " ");

/**
 * The comment a correction leaves on the card. The criterion is quoted unchanged: the corrected card names the same
 * behaviour and the same assertion, and only the location of the test it asks for (the write scope) differs.
 */
export function correctionText(c: Extract<Reconciliation, { kind: "extend" }>): string {
  return [
    "### boros reconciled this card's criteria with its write scope",
    "",
    `A criterion requires a test in \`${c.path}\`, a file outside the write scope. Only that exact path is added; the criterion itself is unchanged.`,
    "",
    `- Criterion (before and after): ${quote(c.criterion)}`,
    `- Write scope before: ${c.scopeBefore.map((s) => `\`${s}\``).join(", ") || "(empty)"}`,
    `- Write scope after: ${c.scopeAfter.map((s) => `\`${s}\``).join(", ")}`,
  ].join("\n");
}

/** What the head is told when the reconciler cannot decide by itself. */
export function escalationText(
  card: string,
  r: Exclude<Reconciliation, { kind: "none" | "extend" }>,
): string {
  if (r.kind === "conflict")
    return `${card}: two acceptance criteria assert opposite outcomes of the same behaviour; boros changed nothing. Decide which holds.\n- ${quote(r.criteria[0])}\n- ${quote(r.criteria[1])}`;
  return `${card}: a criterion requires a test in \`${r.path}\`, which is protected (${r.protectedBy}), so boros did not add it to the write scope. Criterion: ${quote(r.criterion)}`;
}

// ---------- the heart side ----------

/** Reconcile one card.status_changed event; idempotent per event and per finding. */
export async function reconcileBlocked(heart: Heart, event: LoggedEvent): Promise<void> {
  if (event.kind !== "card.status_changed" || event.data.to !== "blocked" || event.card === null) return;
  const done = `${DONE}${event.seq}`;
  const db = heart.d.db;
  if (db.kvGet(done) !== null) return;
  const project = heart.projects.list().find((p) => p.slug === event.project);
  const card = project ? heart.cachedCard(event.project, event.card) : undefined;
  // A replay after the card moved on finds it no longer blocked.
  if (!project || !card || card.status !== "blocked") return;
  // A stop that forbids an automatic retry (ADR 0040) stays stopped.
  const stop = heart.recovery.get(project.slug, card.id);
  if (stop && RETRIES[stop.cause] === 0) return;

  // What was decided is kept until every step is done, so a retry after a failed step finishes the same correction.
  const pendingKey = `${PENDING}${event.seq}`;
  const kept = db.kvGet(pendingKey);
  const result: Reconciliation = kept
    ? (JSON.parse(kept) as Reconciliation)
    : reconcile(card, protectedPatterns(heart.d.settings.get(), project.slug));
  if (result.kind === "none") return;

  if (result.kind === "extend") {
    db.kvSet(pendingKey, JSON.stringify(result));
    let current = card;
    if (!card.writeScope.includes(result.path)) {
      current = Card.parse({ ...card, writeScope: [...card.writeScope, result.path] });
      await heart.backend.updateCard(project, current);
      heart.cacheCard(project.slug, current);
    }
    // A failing comment fails the event, which is retried: the card never goes Ready without it.
    const commented = `${pendingKey}.commented`;
    if (db.kvGet(commented) === null) {
      await heart.backend.comment(project, current, correctionText(result));
      db.kvSet(commented, "1");
    }
    heart.digest.recordNote(project.slug, {
      ref: `criteria-reconcile:${card.id}:${event.seq}`,
      title: `${card.id}: write scope reconciled with its criteria`,
      detail: `Added \`${result.path}\`. Scope before: ${result.scopeBefore.join(", ")}. Scope after: ${result.scopeAfter.join(", ")}. Criterion: ${quote(result.criterion)}`,
    });
    await heart.setCardStatus(project, current, "ready");
    db.kvSet(done, "1");
    return;
  }

  const signature = `${ESCALATED}${project.slug}/${card.id}/${JSON.stringify(result)}`;
  if (db.kvGet(signature) === null) {
    heart.noteForHead(project.slug, escalationText(card.id, result));
    db.kvSet(signature, "1");
  }
  db.kvSet(done, "1");
}

/** The heart module of the reconciler: no methods, only its own wiring (a consumer of the event log, ADR 0072). */
export class HeartCriteriaReconcile {}

declare module "./registry" {
  interface HeartMethods extends HeartCriteriaReconcile {}
}

registerHeartModule(HeartCriteriaReconcile, {
  init: (heart) => {
    heart.eventConsumers.register(CRITERIA_CONSUMER, (event) => reconcileBlocked(heart, event));
  },
});
