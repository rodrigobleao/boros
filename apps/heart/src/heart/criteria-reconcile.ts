import { Card, type LoggedEvent, type Project } from "@boros/shared";
import picomatch from "picomatch";
import { z } from "zod";
import { isAdr } from "../docscope/adr";
import type { Heart } from "../heart";
import { protectedPatterns } from "../pipeline/scope-widening";
import { parseScope } from "../scheduler/scope";
import { registerHeartModule } from "./registry";

/** Name of the event consumer that reconciles a blocked card's criteria with its write scope. */
export const CRITERIA_CONSUMER = "criteria-reconcile";

/**
 * kv prefixes of what the reconciler already did, so a replayed event (a rewind, a restart) repeats nothing: an event
 * it is done with, the correction it decided for an event (kept until every step of it is done), and a finding it
 * already told the head.
 */
const DONE = "criteria-reconcile.done.";
const PENDING = "criteria-reconcile.pending.";
const ESCALATED = "criteria-reconcile.escalated.";

/**
 * Paths no reconciliation may add to a write scope, on top of the project's protected patterns: the Constitution, the
 * sandbox, the settings schema and the lessons. An ADR is protected too (the reconciler cannot tell an accepted one
 * from a proposal), and so is a path that leaves the repository.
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

/**
 * A criterion without where its test lives: "(test in a/b.test.ts)" and any other path are not part of the behaviour,
 * so two criteria that differ only there still assert about the same thing.
 */
function behaviourOf(criterion: string): string {
  return criterion
    .replace(/\([^()]*\)/g, (group) => (testPathsOf(group).length > 0 ? " " : group))
    .replace(PATH_TOKEN, " ");
}

/** What a criterion asserts: the words of its behaviour, and whether it asserts the outcome or its opposite. */
function assertion(text: string): { key: string; positive: boolean } {
  const words = behaviourOf(text)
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

/** A correction the reconciler applies: the exact test paths the criteria name, added to the write scope. */
const Correction = z.object({
  kind: z.literal("extend"),
  paths: z.array(z.string().min(1)).min(1),
  /** The criteria that name those paths, unchanged. */
  criteria: z.array(z.string()).min(1),
  scopeBefore: z.array(z.string()),
  scopeAfter: z.array(z.string()),
});
export type Correction = z.infer<typeof Correction>;

export type Reconciliation =
  | { kind: "none" }
  | Correction
  | { kind: "conflict"; criteria: [string, string] }
  | { kind: "protected"; path: string; criterion: string; protectedBy: string };

/** Why a path can never be added by the reconciler, or undefined when it can. */
function protectedWhy(
  path: string,
  patterns: ReadonlyArray<{ p: string; match: (path: string) => boolean }>,
): string | undefined {
  if (path.split("/").some((s) => s === ".." || s.toLowerCase() === ".git")) return "outside the repository";
  if (isAdr(path)) return "an ADR";
  return patterns.find((m) => m.match(path))?.p;
}

/**
 * Decide what, if anything, the criteria of a blocked card ask of its write scope. Pure. Every test path the criteria
 * name outside the scope is added in one correction; a single protected one among them means none is.
 */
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
  const paths: string[] = [];
  const criteria: string[] = [];
  for (const criterion of card.acceptance)
    for (const path of testPathsOf(criterion)) {
      if (covered(path, card.writeScope, card.repo)) continue;
      const why = protectedWhy(path, patterns);
      if (why) return { kind: "protected", path, criterion, protectedBy: why };
      if (!paths.includes(path)) paths.push(path);
      if (!criteria.includes(criterion)) criteria.push(criterion);
    }
  if (paths.length === 0) return { kind: "none" };
  return {
    kind: "extend",
    paths,
    criteria,
    scopeBefore: [...card.writeScope],
    scopeAfter: [...card.writeScope, ...paths],
  };
}

const quote = (text: string): string => text.replace(/\n+/g, " ");
const ticked = (items: readonly string[]): string => items.map((s) => `\`${s}\``).join(", ");

/**
 * The comment a correction leaves on the card. Each criterion is quoted unchanged: the corrected card names the same
 * behaviour and the same assertion, and only the location of the test it asks for (the write scope) differs.
 */
export function correctionText(c: Correction): string {
  const one = c.paths.length === 1;
  return [
    "### boros reconciled this card's criteria with its write scope",
    "",
    `${c.criteria.length === 1 ? "A criterion requires" : "Criteria require"} ${one ? "a test" : "tests"} in ${ticked(c.paths)}, outside the write scope. Only ${one ? "that exact path is" : "those exact paths are"} added; the criteria themselves are unchanged.`,
    "",
    ...c.criteria.map((criterion) => `- Criterion (before and after): ${quote(criterion)}`),
    `- Write scope before: ${ticked(c.scopeBefore) || "(empty)"}`,
    `- Write scope after: ${ticked(c.scopeAfter)}`,
  ].join("\n");
}

/** The digest entry of a correction: what was added, the scope before and after, and the criteria that asked. */
export function correctionDetail(c: Correction): string {
  return `Added ${ticked(c.paths)}. Scope before: ${c.scopeBefore.join(", ") || "(empty)"}. Scope after: ${c.scopeAfter.join(", ")}. ${c.criteria.map((x) => `Criterion: ${quote(x)}`).join(" ")}`;
}

/** A correction the card's stop does not allow: no automatic retry is pending for it (ADR 0040). */
interface Unretried {
  kind: "unretried";
  paths: string[];
  criteria: string[];
  /** The cause of the stop; null when boros recorded no stop (the card was blocked by hand). */
  cause: string | null;
  /** The spec folder of a spec-backed card, whose write scope the spec phase owns (ADR 0036). */
  spec?: string;
}

/** What the head is told when the reconciler cannot decide by itself. */
export function escalationText(
  card: string,
  r: Exclude<Reconciliation, { kind: "none" | "extend" }> | Unretried,
): string {
  if (r.kind === "conflict")
    return `${card}: two acceptance criteria assert opposite outcomes of the same behaviour; boros changed nothing. Decide which holds.\n- ${quote(r.criteria[0])}\n- ${quote(r.criteria[1])}`;
  if (r.kind === "protected")
    return `${card}: a criterion requires a test in \`${r.path}\`, which is protected (${r.protectedBy}), so boros did not add it to the write scope. Criterion: ${quote(r.criterion)}`;
  if (r.spec)
    return `${card}: its criteria require tests in ${ticked(r.paths)}, outside the write scope, but the card is backed by the spec \`${r.spec}\` and its write scope comes from the spec's phase (ADR 0036), so boros changed nothing. Add the paths to that phase in the spec and retry the card.\n${r.criteria.map((x) => `- ${quote(x)}`).join("\n")}`;
  const stop = r.cause
    ? `its stop (\`${r.cause}\`) has no automatic retry pending (ADR 0040)`
    : "boros recorded no stop with an automatic retry for it";
  return `${card}: its criteria require tests in ${ticked(r.paths)}, outside the write scope, but ${stop}, so boros changed nothing. If the criteria hold, add the paths to the write scope and retry the card.\n${r.criteria.map((x) => `- ${quote(x)}`).join("\n")}`;
}

// ---------- the heart side ----------

/** Tell the head once per card and finding, also when the event is replayed or the card blocks again for it. */
function escalate(
  heart: Heart,
  project: string,
  card: string,
  finding: Parameters<typeof escalationText>[1],
) {
  const key = `${ESCALATED}${project}/${card}/${JSON.stringify(finding)}`;
  const db = heart.d.db;
  if (db.kvGet(key) === "1") return;
  // Marked first: a heart killed in between tells nothing twice.
  db.kvSet(key, "1");
  try {
    heart.noteForHead(project, escalationText(card, finding));
  } catch (e) {
    db.kvSet(key, "");
    throw e;
  }
}

/** The correction kept for an event, when one was decided and is not finished. */
function keptCorrection(heart: Heart, key: string): Correction | null {
  const raw = heart.d.db.kvGet(key);
  if (!raw) return null;
  try {
    const parsed = Correction.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch (e) {
    heart.d.log?.warn(`the kept criteria correction ${key} is unreadable and was dropped: ${String(e)}`);
    return null;
  }
}

/**
 * Carry out a correction, each step at most once whatever came before (a failed step, a restart): the write scope,
 * the comment on the card, the digest entry. A step that fails throws, so the event is delivered again (ADR 0072) and
 * the correction goes on from that step. The card's status is not looked at: once the scope was decided, its records
 * are owed even when the card's retry started meanwhile.
 */
async function applyCorrection(
  heart: Heart,
  project: Project,
  cardId: string,
  correction: Correction,
  key: string,
): Promise<void> {
  const db = heart.d.db;
  const card = heart.cachedCard(project.slug, cardId);
  // The card is gone: nothing is left to correct or to comment on.
  if (!card) return;
  const missing = correction.paths.filter((p) => !card.writeScope.includes(p));
  if (missing.length > 0) {
    await heart.backend.updateCard(
      project,
      Card.parse({ ...card, writeScope: [...card.writeScope, ...missing] }),
    );
    // The card may have moved during the write: only its scope changes in the cache, never its status.
    const now = heart.cachedCard(project.slug, cardId) ?? card;
    const add = correction.paths.filter((p) => !now.writeScope.includes(p));
    heart.cacheCard(project.slug, Card.parse({ ...now, writeScope: [...now.writeScope, ...add] }));
  }
  // The comment is marked as handed over before it is sent: from then on GitHub's outbox owns it (ADR 0067: a heart
  // killed while sending sends it at the next start, never twice), so a replay after a restart never posts a second
  // one. A send that fails while the heart runs is not kept by the outbox: the mark is taken back and the event's
  // retry sends it.
  const sent = `${key}.commented`;
  if (db.kvGet(sent) !== "1") {
    db.kvSet(sent, "1");
    try {
      await heart.backend.comment(
        project,
        heart.cachedCard(project.slug, cardId) ?? card,
        correctionText(correction),
      );
    } catch (e) {
      db.kvSet(sent, "");
      throw e;
    }
  }
  // One entry per correction: the same ref is never written twice.
  heart.digest.recordNote(project.slug, {
    ref: `criteria-reconcile:${cardId}:${key.slice(PENDING.length)}`,
    title: `${cardId}: write scope reconciled with its criteria`,
    detail: correctionDetail(correction),
  });
}

/**
 * Whether the stop of this event has an automatic retry: the card's live retry is still due, or its last recorded
 * stop planned one, was recorded before the event and was not resumed before it (a retry that already ran left the
 * stop as history, and a card blocked by hand later is not that stop's).
 */
function stopHadRetry(heart: Heart, project: string, card: string, event: LoggedEvent): boolean {
  if (heart.recovery.get(project, card)?.dueAt != null) return true;
  const last = heart.recovery.stops.list(project, card).at(-1);
  if (!last || last.backfilled || last.plan !== "retry") return false;
  if (last.stoppedAt > event.at) return false;
  return last.resumedAt === null || last.resumedAt >= event.at;
}

/**
 * Reconcile one card.status_changed event; idempotent per event and per finding.
 *
 * The reconciler never retries a card itself (ADR 0040). It corrects the scope of a card whose stop has an automatic
 * retry pending, and that retry returns the card to Ready with its brief; a card whose stop has none (its cause has no
 * remedy, its retries are used up, the run ruled it out, or it was blocked by hand) is left as it is and told to the
 * head.
 */
export async function reconcileBlocked(heart: Heart, event: LoggedEvent): Promise<void> {
  if (event.kind !== "card.status_changed" || event.data.to !== "blocked" || event.card === null) return;
  const db = heart.d.db;
  const done = `${DONE}${event.seq}`;
  if (db.kvGet(done) !== null) return;
  const project = heart.projects.list().find((p) => p.slug === event.project);
  if (!project) return;

  // A correction already decided for this event is finished first, wherever the card is now.
  const pendingKey = `${PENDING}${event.seq}`;
  const kept = keptCorrection(heart, pendingKey);
  if (kept) {
    await applyCorrection(heart, project, event.card, kept, pendingKey);
    db.kvSet(done, "1");
    return;
  }

  const card = heart.cachedCard(project.slug, event.card);
  // The card may have left blocked already: a due retry can run before this consumer does. Whether the stop had a
  // retry is read from the stop itself below, so the correction still reaches a card that is Ready or running.
  if (!card || card.status === "done" || card.status === "cancelled") return;
  const result = reconcile(card, protectedPatterns(heart.d.settings.get(), project.slug));
  if (result.kind === "none") return;
  if (result.kind !== "extend") {
    escalate(heart, project.slug, card.id, result);
    db.kvSet(done, "1");
    return;
  }

  // A spec-backed card's write scope is read from its spec phase (ADR 0036): a scope added here would vanish at the
  // next read, so the spec is what has to change.
  if (card.spec) {
    escalate(heart, project.slug, card.id, {
      kind: "unretried",
      paths: result.paths,
      criteria: result.criteria,
      cause: null,
      spec: card.spec.dir,
    });
    db.kvSet(done, "1");
    return;
  }
  if (!stopHadRetry(heart, project.slug, card.id, event)) {
    const stop = heart.recovery.get(project.slug, card.id);
    escalate(heart, project.slug, card.id, {
      kind: "unretried",
      paths: result.paths,
      criteria: result.criteria,
      cause: stop?.cause ?? null,
    });
    db.kvSet(done, "1");
    return;
  }
  db.kvSet(pendingKey, JSON.stringify(result));
  await applyCorrection(heart, project, card.id, result, pendingKey);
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
