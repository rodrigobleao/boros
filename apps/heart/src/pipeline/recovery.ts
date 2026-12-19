import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Card } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { numberMigrations, type Renumbering, touchedRegistries } from "../db/migration-numbering";
import { QUOTA_MARGIN_MS } from "../feast/wakeups";
import { CONFLICT_MARKER, type Git, runBoundedCommand } from "../git";
import { CardStops } from "./card-stops";

/** Why the runner stopped a card (ADR 0040). A closed union: every stop names exactly one. */
export const BLOCK_CAUSES = [
  "crash",
  "conflict",
  "ci_failed",
  "ci_cancelled",
  "ci_infrastructure",
  "out_of_scope",
  "no_changes",
  "fang_blocked",
  "review_exhausted",
  "quota_loop",
  "budget_exhausted",
  "stalled",
  "attempt_cap",
  "broke_self_update",
  "deleted_work",
  "no_progress_loop",
] as const;
export const BlockCause = z.enum(BLOCK_CAUSES);
export type BlockCause = z.infer<typeof BlockCause>;

/** No cause is retried automatically more often than this. */
export const MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 10_000;
const BACKOFF_CAP_MS = 300_000;

/** Automatic retries each cause gets (0: no remedy, the card goes to the digest). */
export const RETRIES: Record<BlockCause, number> = {
  crash: MAX_ATTEMPTS,
  conflict: MAX_ATTEMPTS,
  ci_failed: 1,
  ci_cancelled: MAX_ATTEMPTS,
  // Its CI already ran again `ci.infraReruns` times inside the run: one more run later, then the digest (boros#1450).
  ci_infrastructure: 1,
  out_of_scope: MAX_ATTEMPTS,
  no_changes: 1,
  fang_blocked: 1,
  review_exhausted: 0,
  // Not counted: a quota_loop retry is due at the window's reset, once per reset (quotaLoopPlan).
  quota_loop: 0,
  budget_exhausted: 0,
  stalled: MAX_ATTEMPTS,
  // A second cap means the card is too big for one attempt: the autopilot's ladder (FIX-61) rewrites or splits it.
  attempt_cap: 0,
  // Run again once from the new main after its revert; a second broken release leaves it to the digest (HEART-96).
  broke_self_update: 1,
  // Run again once with the deleted work given back; a second deletion leaves it to the digest (boros#1299).
  deleted_work: 1,
  // Its loop already waited and repeated `pipeline.loopLimit` rounds inside the run: one more run later (boros#1425).
  no_progress_loop: 1,
};

/** What the retried run does about each cause, for the fang's retry brief. */
export const REMEDY: Record<BlockCause, string> = {
  crash: "The run crashed. Check the work on the branch and finish the card.",
  conflict:
    "The branch conflicted with the default branch. boros rebased it first; conflicts it could not apply are yours to resolve following the conflict protocol. The card merges only after CI is green on the resolved commit.",
  ci_failed:
    "CI failed on the pull request. boros rebased the branch on the default branch first. Run the project's checks, find why they fail and fix it within the write scope.",
  ci_cancelled: "CI was cancelled before it ran. The change itself did not fail: CI runs again on it.",
  ci_infrastructure:
    "CI failed on GitHub infrastructure (a 5xx, a lost connection, a lost runner) and stayed red through its reruns. The change itself did not fail: CI runs again on it.",
  out_of_scope:
    "The branch changed files outside the write scope. boros widened the write scope with them (inside the repository, no protected path), so the work stands. Check it and finish the card.",
  no_changes:
    "The run produced no changes. Read the reason below and implement the card; if the default branch already meets every acceptance criterion, report done with `alreadyDone` and the evidence of each one; otherwise report blocked with why.",
  fang_blocked:
    "The fang reported blocked. Read the reason below: do what is possible now, or report blocked again with what is missing.",
  review_exhausted:
    "The review kept requesting changes. Address the findings in the reason below. If the review still requests changes, a stronger AI takes one third round (the rescue role); after that the card goes to the digest.",
  quota_loop: "The run kept being refused for quota.",
  budget_exhausted: "The run used its token budget and its one extension.",
  stalled:
    "The run made no progress for too long, so boros stopped it. Check the work already there and continue from it. Avoid whatever hung (a command that never ends, a watcher, a prompt waiting for input).",
  attempt_cap:
    "The run reached the attempt cap twice, even after a wrap-up: the card is likely too big for one attempt. Finish only what is closest to done, or report blocked with the smaller cards it needs.",
  broke_self_update:
    "The card's merged change broke a boros release, which was rolled back, and boros reverted it on the default branch. Your worktree starts from the default branch without it: read the failing step and the load check output below, find why the release failed and implement the card again so that it loads and boots.",
  deleted_work:
    "The run deleted files an earlier run had added on this branch, and the card does not say to delete them. boros put them back: that work is the card's. Build on it and finish the card; never remove those files unless the card asks for it.",
  no_progress_loop:
    "A phase loop of the run (named in the reason below) kept repeating with no new commit, no new CI run and no new review result, waiting longer each time, until boros stopped it. Find why the loop made no progress (a CI that stays red on the same run, a finding the fix never changes) and fix it within the write scope, or report blocked with what is missing.",
};

/** The note of a retry given back because main was red when the card stopped (FIX-110). */
export const FREE_RETRY = "main was red when it stopped: retried without spending an attempt";

/** The note of a card blocked by an exhausted review before the rescue round existed, retried once for it (HEART-112). */
export const RESCUE_PICKUP = "blocked before the rescue round existed: retried once to give it one";

/** The kv key that says a card's rescue round was spent: never a second one, also after a restart (HEART-112). */
export const rescueKey = (project: string, card: string): string => `rescue-round:${project}/${card}`;

/** The kv key naming the card a follow-up was filed from and made to run after (FIX-218). */
export const findingOfKey = (project: string, card: string): string => `finding-of:${project}/${card}`;

/**
 * Of the cards a fang's stop names, those that become new dependencies of its card (FIX-218): known, not cancelled and
 * not held already (done ones too: the card's next run takes their work first). One that, through unfinished cards,
 * depends on the card itself would close a cycle: it is left out and returned as that cycle.
 */
export function waitDependencies(
  cards: ReadonlyArray<Pick<Card, "id" | "status" | "dependsOn">>,
  card: string,
  named: readonly string[],
): { add: string[]; cycles: string[][] } {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const held = new Set(byId.get(card)?.dependsOn ?? []);
  const seen = new Set<string>();
  /** The way from `id` back to the card, when it has one. */
  const back = (id: string): string[] | null => {
    if (id === card) return [id];
    const c = byId.get(id);
    if (!c || c.status === "done" || c.status === "cancelled" || seen.has(id)) return null;
    seen.add(id);
    for (const dep of c.dependsOn) {
      const rest = back(dep);
      if (rest) return [id, ...rest];
    }
    return null;
  };
  const add: string[] = [];
  const cycles: string[][] = [];
  for (const id of new Set(named)) {
    const status = byId.get(id)?.status;
    if (id === card || held.has(id) || status === undefined || status === "cancelled") continue;
    seen.clear();
    const way = back(id);
    if (way) cycles.push([card, ...way]);
    else add.push(id);
  }
  return { add, cycles };
}

/** The wait before the n-th automatic retry of a cause (n from 1): 10 s doubled each time, at most 5 minutes. */
export function backoffMs(n: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** (Math.max(1, n) - 1), BACKOFF_CAP_MS);
}

const Attempts = z.partialRecord(BlockCause, z.number().int().nonnegative());
type Attempts = z.infer<typeof Attempts>;

/** A card's recovery as stored: its last stop and what follows it. */
export interface RecoveryRecord {
  project: string;
  card: string;
  cause: BlockCause;
  /** Automatic retries scheduled so far, per cause. */
  attempts: Attempts;
  /** Why the card last stopped. */
  reason: string;
  stoppedAt: string;
  /** When the pending automatic retry is due; null when none is pending. */
  dueAt: string | null;
  /** Why the last stop has no automatic retry, when it has none. */
  note: string | null;
}

/** What follows a stop: an automatic retry at an absolute time, or the digest, with why. */
export type RecoveryPlan =
  | { kind: "retry"; attempt: number; of: number; dueAt: string }
  | { kind: "digest"; why: string };

interface Row {
  project: string;
  card_id: string;
  cause: string;
  attempts: string;
  reason: string;
  stopped_at: string;
  due_at: string | null;
  note: string | null;
}

/**
 * The recovery of blocked cards, kept in the database so a pending retry survives a restart. It holds no timer: the
 * heart's tick asks which retries are due.
 */
export class RecoveryStore {
  /** Every stop, kept as history (HEART-163): card_recovery holds only the last one. */
  readonly stops: CardStops;

  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.stops = new CardStops(db, now);
  }

  /** Minutes before a quota_loop retry whose window reset is unknown (`feast.quotaRetryMinutes`); the heart wires it. */
  quotaRetryMinutes: () => number = () => 15;

  /**
   * The next reset of the window a card was paused on, when it is known and still ahead (ADR 0051): read from the last
   * usage reading of the runtime its quota wake-up names. A reset already past is the provider lagging, so unknown.
   */
  private nextReset(project: string, card: string): number | null {
    const wake = this.db.get<{ runtime: string | null; quota_window: string }>(
      "SELECT runtime, quota_window FROM quota_wakeups WHERE project = ? AND card_id = ?",
      project,
      card,
    );
    if (!wake?.runtime) return null;
    const row = this.db.get<{ session: string | null; weekly: string | null }>(
      "SELECT session_resets_at AS session, weekly_resets_at AS weekly FROM usage WHERE runtime = ? ORDER BY at DESC, rowid DESC LIMIT 1",
      wake.runtime,
    );
    const at = Date.parse((wake.quota_window === "weekly" ? row?.weekly : row?.session) ?? "");
    return Number.isFinite(at) && at > this.now().getTime() ? at : null;
  }

  /**
   * A card blocked by a quota loop retries by itself, once per reset: when the window resets (plus a margin), or, with
   * no known reset ahead, after `feast.quotaRetryMinutes`. A retry refused again waits for the next reset the same way.
   */
  private quotaLoopPlan(project: string, card: string): RecoveryPlan {
    const attempt = (this.get(project, card)?.attempts.quota_loop ?? 0) + 1;
    const reset = this.nextReset(project, card);
    const dueAt =
      reset !== null
        ? reset + QUOTA_MARGIN_MS
        : this.now().getTime() + Math.max(1, this.quotaRetryMinutes()) * 60_000;
    return { kind: "retry", attempt, of: attempt, dueAt: new Date(dueAt).toISOString() };
  }

  /** What a stop for `cause` leads to, given the card's earlier attempts. Stores nothing. */
  plan(project: string, card: string, cause: BlockCause): RecoveryPlan {
    if (cause === "quota_loop") return this.quotaLoopPlan(project, card);
    const cap = RETRIES[cause];
    if (cap === 0) return { kind: "digest", why: `cause ${cause} has no automatic retry` };
    const done = this.get(project, card)?.attempts[cause] ?? 0;
    if (done >= cap)
      return {
        kind: "digest",
        why: `cause ${cause} already had ${done} automatic ${done === 1 ? "retry" : "retries"}, its limit`,
      };
    const attempt = done + 1;
    return {
      kind: "retry",
      attempt,
      of: cap,
      dueAt: new Date(this.now().getTime() + backoffMs(attempt)).toISOString(),
    };
  }

  /** Store a stop and its plan: a retry counts as an attempt of its cause from now on. */
  record(project: string, card: string, cause: BlockCause, reason: string, plan: RecoveryPlan): void {
    const attempts: Attempts = { ...(this.get(project, card)?.attempts ?? {}) };
    if (plan.kind === "retry") attempts[cause] = plan.attempt;
    this.db.run(
      `INSERT INTO card_recovery (project, card_id, cause, attempts, reason, stopped_at, due_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project, card_id) DO UPDATE SET cause = excluded.cause, attempts = excluded.attempts, reason = excluded.reason,
         stopped_at = excluded.stopped_at, due_at = excluded.due_at, note = excluded.note`,
      project,
      card,
      cause,
      JSON.stringify(attempts),
      reason,
      this.now().toISOString(),
      plan.kind === "retry" ? plan.dueAt : null,
      plan.kind === "digest" ? plan.why : null,
    );
    this.stops.record(
      project,
      card,
      cause,
      reason,
      plan.kind === "retry" ? { kind: "retry", dueAt: plan.dueAt } : { kind: "digest", why: plan.why },
    );
  }

  /** The card's automatic retry started: its last stop is resumed (HEART-163). */
  resumed(project: string, card: string): void {
    this.stops.resumed(project, card);
  }

  /** A rebase moved the card's branch, stopping on `conflicts` (HEART-163): counted when the card merges. */
  rebased(project: string, card: string, conflicts: readonly string[]): void {
    this.stops.rebased(project, card, conflicts);
  }

  get(project: string, card: string): RecoveryRecord | null {
    const row = this.db.get<Row>(
      "SELECT * FROM card_recovery WHERE project = ? AND card_id = ?",
      project,
      card,
    );
    return row ? toRecord(row) : null;
  }

  /** Whether the card waits for an automatic retry. */
  pending(project: string, card: string): boolean {
    return (this.get(project, card)?.dueAt ?? null) !== null;
  }

  /** Whether the card's one rescue round (HEART-112) was spent. */
  rescueUsed(project: string, card: string): boolean {
    return this.db.kvGet(rescueKey(project, card)) !== null;
  }

  /** Spend the card's rescue round, before it starts: a restart never gives it a second one. */
  spendRescue(project: string, card: string): void {
    this.db.kvSet(rescueKey(project, card), this.now().toISOString());
  }

  /**
   * Give back a rescue round that a quota park cut short before it could work (boros#1298): the card's next run may
   * take it again, so the round is not lost to a pause.
   */
  refundRescue(project: string, card: string): void {
    this.db.run("DELETE FROM kv WHERE key = ?", rescueKey(project, card));
  }

  /**
   * Cards blocked by an exhausted review before the rescue round existed (HEART-112): each gets one automatic retry,
   * due now, whose run ends in the rescue round. Counted as that cause's attempt, so it never happens twice. Returns
   * the cards scheduled.
   */
  pickUpExhaustedReviews(): string[] {
    const picked: string[] = [];
    const rows = this.db.all<Row>(
      "SELECT * FROM card_recovery WHERE cause = 'review_exhausted' AND due_at IS NULL",
    );
    for (const row of rows) {
      const record = toRecord(row);
      if (!record || (record.attempts.review_exhausted ?? 0) > 0) continue;
      if (this.rescueUsed(record.project, record.card)) continue;
      this.db.run(
        "UPDATE card_recovery SET attempts = ?, due_at = ?, note = ? WHERE project = ? AND card_id = ?",
        JSON.stringify({ ...record.attempts, review_exhausted: 1 }),
        this.now().toISOString(),
        RESCUE_PICKUP,
        record.project,
        record.card,
      );
      picked.push(`${record.project}/${record.card}`);
    }
    return picked;
  }

  /** Retries whose time has come, oldest first; cards blocked before the rescue round get theirs first. */
  due(): RecoveryRecord[] {
    this.pickUpExhaustedReviews();
    return this.db
      .all<Row>(
        "SELECT * FROM card_recovery WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at",
        this.now().toISOString(),
      )
      .flatMap((r) => {
        const record = toRecord(r);
        return record ? [record] : [];
      });
  }

  /** The pending retry was started or cannot happen: the attempts stay counted. */
  clearPending(project: string, card: string, note: string | null = null): void {
    this.db.run(
      "UPDATE card_recovery SET due_at = NULL, note = COALESCE(?, note) WHERE project = ? AND card_id = ?",
      note,
      project,
      card,
    );
  }

  /**
   * Make the retry planned for a stop of `cause` due now, when the tick dropped it before the card read as blocked.
   * A retry still pending keeps its scheduled time (ADR 0040: the backoff counts from the stop), so it is never made
   * due earlier. The attempt it was charged stays counted: nothing is refunded and no stop past its cap is revived.
   */
  rearm(project: string, card: string, cause: BlockCause): boolean {
    const record = this.get(project, card);
    if (!record || record.cause !== cause || record.dueAt !== null) return false;
    this.db.run(
      "UPDATE card_recovery SET due_at = ? WHERE project = ? AND card_id = ?",
      this.now().toISOString(),
      project,
      card,
    );
    return true;
  }

  /**
   * Retry at once, without spending an attempt, a card stopped for one of `causes` at or after `since`: a stop main's
   * red CI caused, not the card (FIX-110). The attempt its pending retry was charged is given back. Returns whether
   * the card was retried.
   */
  retryFree(project: string, card: string, causes: readonly BlockCause[], since: string): boolean {
    const record = this.get(project, card);
    if (!record || !causes.includes(record.cause) || record.stoppedAt < since) return false;
    const attempts: Attempts = { ...record.attempts };
    if (record.dueAt !== null) attempts[record.cause] = Math.max(0, (attempts[record.cause] ?? 1) - 1);
    this.db.run(
      "UPDATE card_recovery SET attempts = ?, due_at = ?, note = ? WHERE project = ? AND card_id = ?",
      JSON.stringify(attempts),
      this.now().toISOString(),
      FREE_RETRY,
      project,
      card,
    );
    return true;
  }

  /**
   * The cause of these blocked cards is gone (CI runs again, FIX-97): their retry is due now, whatever their attempts
   * so far, which stay counted. Returns the cards made due.
   */
  resumeNow(project: string, causes: readonly BlockCause[]): string[] {
    const now = this.now().toISOString();
    const cards = this.db
      .all<Row>("SELECT * FROM card_recovery WHERE project = ?", project)
      .filter((r) => (causes as readonly string[]).includes(r.cause))
      .map((r) => r.card_id);
    for (const card of cards)
      this.db.run(
        "UPDATE card_recovery SET due_at = ?, note = NULL WHERE project = ? AND card_id = ?",
        now,
        project,
        card,
      );
    return cards;
  }

  /** Forget the card's recovery: it is done or cancelled, or the user retried it. */
  drop(project: string, card: string): void {
    this.db.run("DELETE FROM card_recovery WHERE project = ? AND card_id = ?", project, card);
    // The history keeps the stop: it ends done or cancelled, or resumes when retried by hand.
    this.stops.dropped(project, card);
  }
}

function toRecord(row: Row): RecoveryRecord | null {
  const cause = BlockCause.safeParse(row.cause);
  if (!cause.success) return null;
  let attempts: Attempts = {};
  try {
    const parsed = Attempts.safeParse(JSON.parse(row.attempts));
    if (parsed.success) attempts = parsed.data;
  } catch {
    // Not JSON: the heart wrote it, so this never happens; counting from zero only allows a retry more.
  }
  return {
    project: row.project,
    card: row.card_id,
    cause: cause.data,
    attempts,
    reason: row.reason,
    stoppedAt: row.stopped_at,
    dueAt: row.due_at,
    note: row.note,
  };
}

/** The issue's stop comment: the cause, why, and what follows. */
export function stopComment(cause: BlockCause, why: string, plan: RecoveryPlan | null): string {
  const next =
    plan === null
      ? ""
      : plan.kind === "retry"
        ? `\n\nboros retries it automatically at ${plan.dueAt} (attempt ${plan.attempt} of ${plan.of} for this cause).`
        : `\n\nNo automatic retry: ${plan.why}. The digest lists it.`;
  return `### boros stopped this card\n\n**Cause:** \`${cause}\`\n\n${why}${next}`;
}

/** Why a blocked card waits for the user, as the digest lists it: cause, attempts and the last stop reason. */
export function digestWhy(record: RecoveryRecord): string {
  const n = record.attempts[record.cause] ?? 0;
  const tries = `${n} automatic ${n === 1 ? "retry" : "retries"}`;
  const note = record.note ? ` (${record.note})` : "";
  return `cause ${record.cause}, ${tries}${note}. Last stop: ${record.reason}`;
}

/**
 * Why a blocked card stopped, for a run summary: the digest's text, or for a card waiting for its automatic retry,
 * when that retry is due.
 */
export function blockedWhy(record: RecoveryRecord): string {
  if (!record.dueAt) return digestWhy(record);
  const n = record.attempts[record.cause] ?? 1;
  return `cause ${record.cause}, automatic retry ${n} due at ${record.dueAt}. Last stop: ${record.reason}`;
}

/** The conflict protocol a fang follows to resolve a rebase, or "" when the brain has none. */
export function conflictProtocol(brainDir: string): string {
  try {
    return readFileSync(join(brainDir, "protocols", "conflict.md"), "utf8").trim();
  } catch {
    // A brain without the protocol: the fang is still told what to do in its prompt.
    return "";
  }
}

/**
 * Bring a card's branch onto `base`. A plain rebase first; when that conflicts, the branch's commits are squashed into
 * one (cards merge by squash anyway) and rebased again, which leaves the rebase stopped on that single commit with its
 * conflicted files listed. `moved` says whether the branch changed.
 */
export async function rebaseOnto(
  git: Git,
  base: string,
  message: string,
): Promise<{ moved: boolean; conflicts: string[] }> {
  if ((await git.tryRun("merge-base", "--is-ancestor", base, "HEAD")).ok)
    return { moved: false, conflicts: [] };
  if (await git.rebase(base)) return { moved: true, conflicts: [] };
  const fork = await git.run("merge-base", "HEAD", base);
  await git.run("reset", "--soft", fork);
  await git.run("commit", "--allow-empty", "-m", message);
  const r = await git.tryRun("rebase", base);
  if (r.ok) return { moved: true, conflicts: [] };
  const conflicts = (await git.run("diff", "--name-only", "--diff-filter=U"))
    .split("\n")
    .filter((f) => f !== "");
  if (conflicts.length === 0) {
    await git.tryRun("rebase", "--abort");
    throw new Error(`rebasing onto ${base} failed: ${r.out.slice(0, 500)}`);
  }
  return { moved: true, conflicts };
}

/**
 * Bring a card's branch onto `base` before its pull request and before each review round (early integration, FIX-138,
 * ADR 0062): its new migrations are renumbered after `base`'s highest and their registries merge with git's union
 * driver, as at merge (ADR 0057), then the branch is rebased as rebaseOnto does, stopping on its conflicts for the
 * fang. Call it with `base` fetched and the worktree clean.
 */
export async function integrateOnto(
  git: Git,
  worktree: string,
  base: string,
  message: string,
): Promise<{ moved: boolean; conflicts: string[]; renumbered: Renumbering[] }> {
  const renumbered = await numberMigrations(git, worktree, base, message);
  for (const registry of await touchedRegistries(git, worktree, base)) await git.unionMerge(registry);
  const step = await rebaseOnto(git, base, message);
  return { moved: step.moved || renumbered.length > 0, conflicts: step.conflicts, renumbered };
}

/**
 * Finish a rebase whose conflicts a fang resolved. Resolves with the files still unresolved (conflict markers left in
 * them, or the rebase would not continue); empty when the rebase is complete.
 */
export async function finishRebase(git: Git, worktree: string, conflicts: string[]): Promise<string[]> {
  const marked = conflicts.filter((f) => {
    try {
      return CONFLICT_MARKER.test(readFileSync(join(worktree, f), "utf8"));
    } catch {
      // Deleted while resolving: a valid resolution.
      return false;
    }
  });
  if (marked.length > 0) return marked;
  await git.run("add", "-A");
  const r = await git.tryRun("-c", "core.editor=true", "rebase", "--continue");
  if (r.ok) return [];
  const left = (await git.tryRun("diff", "--name-only", "--diff-filter=U")).out
    .split("\n")
    .filter((f) => f !== "");
  return left.length > 0 ? left : conflicts;
}

/**
 * Give a worktree back the work kept for its branch (FIX-137): every path whose content on each side of the
 * operation is what it was when kept gets its kept content, staged. Paths the default branch or the card changed
 * since, and conflicts nobody had resolved, are left as they are. Returns the paths given back.
 */
export async function restoreKept(git: Git, branch: string): Promise<string[]> {
  const kept = await git.readKept(branch);
  if (!kept) return [];
  const now = await git.sides();
  const differing = async (side: string) =>
    (await git.run("diff", "--name-only", "--no-renames", "-z", side, kept.ref, "--"))
      .split("\0")
      .filter((f) => f !== "");
  const paths = new Set([...(await differing(kept.sides.main)), ...(await differing(kept.sides.card))]);
  const blob = async (commit: string, path: string) =>
    (await git.tryRun("rev-parse", "--verify", "--quiet", `${commit}:${path}`)).out;
  const restored: string[] = [];
  for (const path of paths) {
    if (kept.undecided.includes(path)) continue;
    // A package manager can be interrupted after writing marker-free bytes. Only a successful regeneration
    // stages the lockfile in the real index. Leave unfinished ones to the package manager on this attempt.
    if (kept.unmerged?.includes(path) && Object.hasOwn(LOCKFILE_COMMANDS, basename(path))) continue;
    let same = true;
    for (const side of ["main", "card", "base"] as const)
      same &&= (await blob(kept.sides[side], path)) === (await blob(now[side], path));
    if (!same) continue;
    const spec = `:(literal)${path}`;
    if ((await blob(kept.ref, path)) === "") await git.run("rm", "-q", "-f", "--ignore-unmatch", "--", spec);
    else await git.run("checkout", kept.ref, "--", spec);
    restored.push(path);
  }
  return restored;
}

/** How each lockfile is regenerated from its manifest, keeping the default branch's resolutions (FIX-87). */
export const LOCKFILE_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  "pnpm-lock.yaml": ["pnpm", "install", "--lockfile-only", "--ignore-scripts"],
  "package-lock.json": [
    "npm",
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ],
  "yarn.lock": ["yarn", "install", "--mode", "update-lockfile"],
};

/** Runs a package manager command in a folder. */
export type LockfileExec = (
  cmd: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
) => Promise<{ ok: boolean; out: string }>;

const LOCKFILE_TIMEOUT_MS = 10 * 60_000;

/** The real package managers, with a time limit. */
export const runPackageManager: LockfileExec = async (cmd, args, cwd, signal) => {
  const { r, timedOut } = await runBoundedCommand(cmd, args, { cwd, timeout: LOCKFILE_TIMEOUT_MS, signal });
  const failure = timedOut ? `${cmd} timed out` : r.failed ? r.shortMessage : "";
  return { ok: !r.failed && !timedOut, out: [r.stdout, r.stderr, failure].filter(Boolean).join("\n").trim() };
};

/**
 * During a stopped rebase, resolve each conflicted lockfile by regenerating it: the default branch's lockfile, then
 * the package manager adds what this card's manifests need. A lockfile whose manifest also conflicts, or whose
 * regeneration fails, stays conflicted for the fang. Returns the regenerated files and the conflicts left.
 */
export async function regenerateLockfiles(
  git: Git,
  worktree: string,
  conflicts: string[],
  exec: LockfileExec = runPackageManager,
  signal?: AbortSignal,
): Promise<{ regenerated: string[]; left: string[]; failures: string[] }> {
  const regenerated: string[] = [];
  const failures: string[] = [];
  const left: string[] = [];
  const manifestConflicts = new Set(
    conflicts.filter((f) => basename(f) === "package.json").map((f) => dirname(f)),
  );
  for (const file of conflicts) {
    const command = LOCKFILE_COMMANDS[basename(file)];
    // A manifest in conflict must be resolved first: the fang does both.
    const blocked = [...manifestConflicts].some(
      (d) => d === dirname(file) || d.startsWith(`${dirname(file)}/`),
    );
    const head = command?.[0];
    if (!command || !head || blocked) {
      left.push(file);
      continue;
    }
    // In a rebase, "ours" is the branch being rebased onto: the default branch.
    await git.run("checkout", "--ours", "--", file);
    signal?.throwIfAborted();
    const r = await exec(head, command.slice(1), join(worktree, dirname(file)), signal);
    signal?.throwIfAborted();
    if (!r.ok) {
      // Back to the conflict, for the fang.
      await git.tryRun("checkout", "-m", "--", file);
      failures.push(`${file}: ${r.out.slice(-500)}`);
      left.push(file);
      continue;
    }
    await git.run("add", "--", file);
    regenerated.push(file);
  }
  return { regenerated, left, failures };
}

/** Leave a stopped rebase, so the branch is as it was before it (squashed). */
export async function abortRebase(git: Git): Promise<void> {
  await git.tryRun("rebase", "--abort");
}

/**
 * Where a card's run starts. A branch that exists on the remote holds the card's pull request (deleting it closes
 * the pull request): every run continues on it, whatever brought the card back to Ready (a restart of boros, a
 * recovery, a retry, a move by hand). Only an explicit restart from scratch starts over, on a new branch.
 */
export type CardStart =
  /** Continue on `ref`, the card's earlier work; `remote` is the remote branch's commit, null when it has none. */
  { kind: "resume"; ref: string; remote: string | null } | { kind: "fresh" };

/**
 * The ref holding a card's earlier work, or null when its branch no longer exists. The remote branch (the one of the
 * pull request) wins, unless the local one only adds commits to it.
 */
export async function findCardBranch(
  git: Git,
  branch: string,
): Promise<{ ref: string | null; remote: string | null }> {
  const resolve = async (ref: string) => {
    const r = await git.tryRun("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    return r.ok ? r.out : null;
  };
  const localRef = `refs/heads/${branch}`;
  const remoteRef = `refs/remotes/origin/${branch}`;
  const local = await resolve(localRef);
  const remote = await resolve(remoteRef);
  if (!remote) return { ref: local ? localRef : null, remote: null };
  const ahead = local && (await git.tryRun("merge-base", "--is-ancestor", remoteRef, localRef)).ok;
  return { ref: ahead ? localRef : remoteRef, remote };
}

/**
 * Decide where a card's run starts, from the refs last fetched. `retry`: a blocked card retried, which also keeps a
 * branch that was never pushed. `fresh`: the user restarted the card from scratch on this (new) branch.
 */
export async function cardStart(
  git: Git,
  branch: string,
  { retry, fresh }: { retry: boolean; fresh: boolean },
): Promise<CardStart> {
  if (fresh) return { kind: "fresh" };
  const { ref, remote } = await findCardBranch(git, branch);
  if (ref && (remote !== null || retry)) return { kind: "resume", ref, remote };
  return { kind: "fresh" };
}

/**
 * A branch name for a card restarted from scratch: `name` itself when no branch has it, locally or on the remote,
 * otherwise `name-2`, `name-3`… The old branch is kept, with its closed pull request.
 */
export async function unusedBranch(git: Git, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    if ((await findCardBranch(git, candidate)).ref === null) return candidate;
  }
}
