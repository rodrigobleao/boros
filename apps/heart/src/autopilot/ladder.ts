import type { Card, Project } from "@boros/shared";
import type { Db } from "../db/database";
import type { BlockCause, RecoveryRecord } from "../pipeline/recovery";
import type { Approval, Proposal, Remedy, RemedyAsk } from "./remedy";

/**
 * The words of the stop after a final round that still asks for changes (pipeline/runner/rescue-round.ts
 * finalRoundStop): the card cannot be split and waits in the digest for the user (ADR 0117).
 */
export const FINAL_ROUND_STOP = "after its final clean round";

/**
 * Whether a stop ended a card's final clean round (ADR 0117): no remedy (triage, the operator's diagnosis, the
 * autopilot's ladder) retries, splits or cancels it.
 */
export function finalRoundEnded(stop: { cause: string; reason: string } | null | undefined): boolean {
  return stop?.cause === "review_exhausted" && stop.reason.includes(FINAL_ROUND_STOP);
}

/**
 * The autopilot's escalation ladder (FIX-61, ADR 0069). A blocked card whose automatic retries are used up (ADR 0040)
 * does not wait for the user: it climbs, one rung per tick at most, from a rewritten brief to a split to a cancel
 * with a recorded reason. Each climb has three steps: a rescue session chooses the remedy among the rungs still open
 * (or asking the user), the judge approves it (a denial applies the default rung), and a remedy that needs the user
 * becomes exactly one needs_decision question, after which the card climbs no further for that situation. A cause
 * whose remedy always needs a person (a run past its budget) asks at once. The same card never climbs twice for the
 * same situation within 24 hours.
 */

/** The rungs, in order. `ask` stands alone: it is the only rung of a situation that needs the user. */
export const LADDER_STEPS = ["rewrite", "split", "cancel"] as const;
export type LadderStep = (typeof LADDER_STEPS)[number] | "ask";

/**
 * A card waits this long after its stop (or after it was first seen blocked) before it climbs: long past the last
 * automatic retry's backoff (5 minutes), and time for a user who saw the stop to retry or cancel it first.
 */
export const LADDER_GRACE_MS = 2 * 60 * 60_000;
/** When a card blocked before the autopilot's first pass counts as seen: long past any grace (FIX-189). */
const LONG_AGO = "1970-01-01T00:00:00.000Z";
const FIRST_START = "autopilot.first-start";
/** The same card never climbs twice for the same situation within this window. */
export const LADDER_WINDOW_MS = 24 * 60 * 60_000;

/**
 * What a blocked card is stuck on: its recorded cause, a push the remote rejected (a cause of its own, whatever stop
 * named it), or `unrecorded` for a card blocked before causes were stored (HEART-24).
 */
export type Situation = BlockCause | "push_rejected" | "unrecorded";

/** Causes whose remedy needs the user: a retry would spend a fresh budget without them (ADR 0040). */
const NEEDS_USER: ReadonlySet<Situation> = new Set<Situation>(["budget_exhausted"]);

const PUSH_REJECTED = /push\b[^\n]*\brejected|\[rejected\]|non-fast-forward|failed to push/i;

/** The situation of a blocked card, from its recovery record (null: blocked before causes were stored). */
export function situationOf(record: RecoveryRecord | null): Situation {
  if (!record) return "unrecorded";
  if (PUSH_REJECTED.test(record.reason)) return "push_rejected";
  return record.cause;
}

/** What the rewritten brief tells the next fang about each situation it is likely to meet. */
const HINT: Partial<Record<Situation, string>> = {
  out_of_scope:
    "The branch changed files outside the write scope, possibly in a commit boros made itself (a wip commit after a restart, a lessons commit). Compare `git diff --name-status $(git merge-base HEAD origin/main)...HEAD` with the write scope and restore every file outside it from the merge base (`git checkout <merge-base> -- <file>`); keep only the card's own work.",
  push_rejected:
    "The remote refused the branch's push (it moved meanwhile, or the push was not a fast-forward). Bring the branch onto `origin/<branch>` and `origin/main` without dropping either side's work, then finish the card; boros pushes it.",
  review_exhausted:
    "The review kept requesting changes, even after the rescue round. Address each finding in the reason below one by one, or answer it with evidence on the pull request; drop anything the acceptance criteria do not ask for.",
  no_changes:
    "The run produced no changes. If the work is already on the default branch (another card did it), report done and map each criterion to the test that covers it there; otherwise implement it now.",
  fang_blocked:
    "The fang reported blocked. Do the part that is possible now; if the rest is out of reach, report blocked with the smaller cards it needs: boros splits the card next.",
  unrecorded:
    "The card was blocked before boros recorded why. Read the last stop comment on its issue and the branch, then finish it.",
};

/** The brief the rewrite rung retries the card with: the stop reason and the work that remains. */
export function rewriteBrief(card: Card, situation: Situation, reason: string): string {
  const criteria = card.acceptance.map((a, i) => `${i + 1}. ${a}`).join("\n");
  return [
    `Autopilot (FIX-61): ${card.id} stopped for \`${situation}\` and its automatic retries are used up, so boros rewrote its brief instead of waiting for the user.`,
    "",
    `**Why it stopped:** ${reason.trim() || "no reason was recorded"}`,
    "",
    HINT[situation] ?? "Read the reason above, then finish the card.",
    "",
    "**Remaining work:** check each acceptance criterion against the branch and finish those not met yet:",
    criteria,
    "",
    "If the card still cannot be finished as written, report blocked with why: boros splits it into smaller cards next, and cancels it with the reason recorded if that fails too.",
  ].join("\n");
}

/** One rung climbed, as recorded. */
export interface Climb {
  project: string;
  card: string;
  situation: Situation;
  step: LadderStep;
  climbedAt: string;
  reason: string;
}

interface LadderRow {
  project: string;
  card_id: string;
  situation: string;
  step: string;
  climbed_at: string;
  reason: string;
}

/** The ladder's state in the database: which rung each card is on, per situation, and when it was first seen blocked. */
export class LadderStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  last(project: string, card: string, situation: Situation): Climb | null {
    const row = this.db.get<LadderRow>(
      "SELECT * FROM autopilot_ladder WHERE project = ? AND card_id = ? AND situation = ?",
      project,
      card,
      situation,
    );
    return row
      ? {
          project: row.project,
          card: row.card_id,
          situation: row.situation as Situation,
          step: row.step as LadderStep,
          climbedAt: row.climbed_at,
          reason: row.reason,
        }
      : null;
  }

  /** Every rung a card climbed, oldest first. */
  history(project: string, card: string): Climb[] {
    return this.db
      .all<LadderRow>(
        "SELECT * FROM autopilot_ladder WHERE project = ? AND card_id = ? ORDER BY climbed_at",
        project,
        card,
      )
      .map((row) => ({
        project: row.project,
        card: row.card_id,
        situation: row.situation as Situation,
        step: row.step as LadderStep,
        climbedAt: row.climbed_at,
        reason: row.reason,
      }));
  }

  record(project: string, card: string, situation: Situation, step: LadderStep, reason: string): void {
    this.db.run(
      `INSERT INTO autopilot_ladder (project, card_id, situation, step, climbed_at, reason) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project, card_id, situation) DO UPDATE SET step = excluded.step, climbed_at = excluded.climbed_at,
         reason = excluded.reason`,
      project,
      card,
      situation,
      step,
      this.now().toISOString(),
      reason,
    );
  }

  /** When the card was first seen blocked; seen now when it never was. */
  seen(project: string, card: string): string {
    const row = this.db.get<{ seen_at: string }>(
      "SELECT seen_at FROM autopilot_seen WHERE project = ? AND card_id = ?",
      project,
      card,
    );
    if (row) return row.seen_at;
    const at = this.now().toISOString();
    this.db.run("INSERT INTO autopilot_seen (project, card_id, seen_at) VALUES (?, ?, ?)", project, card, at);
    return at;
  }

  /** When each of the project's cards was first seen blocked, in one statement (the tick's budget, FIX-120). */
  seenAll(project: string): Map<string, string> {
    const rows = this.db.all<{ card_id: string; seen_at: string }>(
      "SELECT card_id, seen_at FROM autopilot_seen WHERE project = ?",
      project,
    );
    return new Map(rows.map((r) => [r.card_id, r.seen_at]));
  }

  /**
   * The autopilot's first start on this database (FIX-189): every card the card cache holds as blocked is seen "long
   * ago", so it climbs at the first tick instead of waiting a grace from the update, whatever the cache held when the
   * autopilot's migration ran. Runs before any tick, so no card blocked by this heart is mistaken for an older one.
   * Cards already seen keep their time. Once per database: returns whether it ran.
   */
  firstStart(): boolean {
    if (this.db.kvGet(FIRST_START)) return false;
    this.db.tx(() => {
      this.db.run(
        "INSERT OR IGNORE INTO autopilot_seen (project, card_id, seen_at) SELECT project, id, ? FROM cards WHERE status = 'blocked'",
        LONG_AGO,
      );
      this.db.kvSet(FIRST_START, this.now().toISOString());
    });
    return true;
  }

  /** The card is no longer blocked: a later block is seen afresh. */
  unseen(project: string, card: string): void {
    this.db.run("DELETE FROM autopilot_seen WHERE project = ? AND card_id = ?", project, card);
  }
}

/** What the ladder needs from the heart. Each remedy resolves with why it failed, or null when it was applied. */
export interface LadderDeps {
  store: LadderStore;
  now: () => Date;
  /** The card's recovery (ADR 0040), or null when none was stored. */
  recovery: (project: string, card: string) => RecoveryRecord | null;
  /** Whether the card's one rescue round (ADR 0053) was spent. */
  rescueUsed: (project: string, card: string) => boolean;
  /** The card as it is now, or null when it is gone. */
  current: (project: Project, card: string) => Promise<Card | null>;
  /** Whether a run of this process holds the card. */
  running: (project: string, card: string) => boolean;
  /** Retry the card on its branch with a rewritten brief, back to Ready. */
  rewrite: (project: Project, card: Card, brief: string, record: RecoveryRecord | null) => Promise<void>;
  /** Split the card with the replan routine (HEART-114) and send its first piece back to Ready. */
  split: (
    project: Project,
    card: Card,
    reason: string,
  ) => Promise<{ ok: true } | { ok: false; reason: string; unsplittable?: true }>;
  /** Cancel the card, with its reason on the issue. */
  cancel: (project: Project, card: Card, reason: string) => Promise<void>;
  /** Step 1: a rescue session proposes a remedy among `ask.allowed`; null when it proposes none. */
  propose: (ask: RemedyAsk) => Promise<Proposal | null>;
  /** Step 2: the judge approves the proposal, denies it (the default rung applies) or leaves it to the user. */
  approve: (ask: RemedyAsk, proposal: Proposal) => Promise<Approval>;
  /** Step 3: the one needs_decision question a remedy that needs the user produces. */
  ask: (project: Project, card: Card, question: string, options: string[]) => Promise<void>;
  /** A note for the project's head: what the autopilot did. */
  note: (project: string, text: string) => void;
  /**
   * A note about a routine step the event log already narrates (a retry, the card's move out of Blocked): the head
   * hears it without a chat message (boros#1600). Without it, `note` takes it.
   */
  routine?: (project: string, text: string) => void;
  /** Reports a remedy that failed (the heart's problem callback): the card climbs that rung again next pass. */
  problem: (e: unknown, where: string) => void;
}

/** What one climb did to a card. */
export type ClimbOutcome =
  | {
      card: string;
      step: LadderStep;
      outcome: "rewritten" | "split" | "cancelled" | "asked";
      reason: string;
      /** How the remedy was chosen: the rescue's proposal and the judge's verdict on it. */
      choice?: { proposed: Remedy; by: "rescue" | "default"; approval: Approval["verdict"] };
    }
  | { card: string; outcome: "waiting"; why: string };

/**
 * The cards whose blocked state the ladder owns: blocked, not running, no automatic retry pending, and not a card
 * waiting for its one rescue round (ADR 0053 picks those up first).
 */
function owned(d: LadderDeps, project: Project, card: Card): { record: RecoveryRecord | null } | null {
  if (card.status !== "blocked" || d.running(project.slug, card.id)) return null;
  const record = d.recovery(project.slug, card.id);
  if (record?.dueAt) return null;
  // A card that cannot be split had its final clean round: it waits in the digest for the user (ADR 0117).
  if (finalRoundEnded(record)) return null;
  if (
    record?.cause === "review_exhausted" &&
    (record.attempts.review_exhausted ?? 0) === 0 &&
    !d.rescueUsed(project.slug, card.id)
  )
    return null;
  return { record };
}

/** The rung a card climbs next for a situation, or why it waits. */
function nextStep(d: LadderDeps, project: string, card: string, situation: Situation): LadderStep | string {
  const last = d.store.last(project, card, situation);
  if (last && d.now().getTime() - Date.parse(last.climbedAt) < LADDER_WINDOW_MS)
    return `it climbed for \`${situation}\` at ${last.climbedAt}; once in 24 hours`;
  if (last?.step === "ask") return `its question for \`${situation}\` was asked at ${last.climbedAt}`;
  if (NEEDS_USER.has(situation)) return "ask";
  const at = last ? LADDER_STEPS.indexOf(last.step as (typeof LADDER_STEPS)[number]) + 1 : 0;
  return LADDER_STEPS[Math.min(at, LADDER_STEPS.length - 1)] ?? "cancel";
}

/**
 * One pass of the ladder over a project's cards: every blocked card it owns climbs one rung, at most once per
 * situation in 24 hours. Cards no longer blocked are forgotten, so a later block starts its grace afresh. Never
 * throws for one card: a remedy that fails is reported through `problem`, its rung is not recorded, and the card
 * climbs that rung again at the next pass.
 */
export async function climb(d: LadderDeps, project: Project, cards: Card[]): Promise<ClimbOutcome[]> {
  const outcomes: ClimbOutcome[] = [];
  // Read once: a statement per card would run on every tick for every finished card (FIX-120's tick budget).
  const seen = d.store.seenAll(project.slug);
  for (const card of cards) {
    if (card.status !== "blocked") {
      if (seen.has(card.id)) d.store.unseen(project.slug, card.id);
      continue;
    }
    const mine = owned(d, project, card);
    if (!mine) continue;
    const { record } = mine;
    const first = seen.get(card.id) ?? d.store.seen(project.slug, card.id);
    const since = record ? record.stoppedAt : first;
    if (d.now().getTime() - Date.parse(since) < LADDER_GRACE_MS) {
      outcomes.push({ card: card.id, outcome: "waiting", why: "inside the grace after its stop" });
      continue;
    }
    const situation = situationOf(record);
    const step = nextStep(d, project.slug, card.id, situation);
    if (step !== "rewrite" && step !== "split" && step !== "cancel" && step !== "ask") {
      outcomes.push({ card: card.id, outcome: "waiting", why: step });
      continue;
    }
    const why = record?.reason.trim() || "no reason was recorded";
    try {
      if (step === "ask") {
        outcomes.push(await apply(d, project, card, situation, step, why, record));
        continue;
      }
      const chosen = await choose(d, project, card, situation, step, why);
      // The rescue and the judge take minutes: the user may have retried or cancelled the card meanwhile.
      const fresh = await d.current(project, card.id);
      const still = fresh ? owned(d, project, fresh) : null;
      if (!fresh || !still || still.record?.stoppedAt !== record?.stoppedAt) {
        outcomes.push({ card: card.id, outcome: "waiting", why: "it changed while its remedy was chosen" });
        continue;
      }
      const outcome = await apply(d, project, fresh, situation, chosen.step, why, record, chosen.note);
      outcomes.push(outcome.outcome === "waiting" ? outcome : { ...outcome, choice: chosen.choice });
    } catch (e) {
      d.problem(e, `the autopilot's ${step} rung for ${project.slug}/${card.id} (\`${situation}\`)`);
    }
  }
  return outcomes;
}

/**
 * Steps 1 and 2 of a climb: the rescue proposes a remedy among the rungs at or above the default one (or asking the
 * user), and the judge approves it. A denial, or no proposal, applies the default rung; a remedy the judge leaves to
 * the user becomes the one question.
 */
async function choose(
  d: LadderDeps,
  project: Project,
  card: Card,
  situation: Situation,
  fallback: (typeof LADDER_STEPS)[number],
  why: string,
): Promise<{ step: LadderStep; note: string | null; choice: NonNullable<ClimbChoice> }> {
  const allowed: Remedy[] = [...LADDER_STEPS.slice(LADDER_STEPS.indexOf(fallback)), "ask"];
  const ask: RemedyAsk = { project, card, situation, why, allowed, fallback };
  const proposed = await d.propose(ask);
  const proposal: Proposal = proposed ?? {
    remedy: fallback,
    reason: "the rescue proposed nothing: the ladder's next rung",
  };
  const by = proposed ? "rescue" : "default";
  const approval = await d.approve(ask, proposal);
  const choice = { proposed: proposal.remedy, by, approval: approval.verdict } as const;
  if (approval.verdict === "user")
    return {
      step: "ask",
      note: `The rescue proposes to ${proposal.remedy} it (${proposal.reason}); the judge left it to you: ${approval.why}.`,
      choice,
    };
  if (approval.verdict === "denied") return { step: fallback, note: null, choice };
  return {
    step: proposal.remedy,
    note: proposal.remedy === "ask" ? `The rescue needs you: ${proposal.reason}.` : null,
    choice,
  };
}

type ClimbChoice = Extract<ClimbOutcome, { step: LadderStep }>["choice"];

async function apply(
  d: LadderDeps,
  project: Project,
  card: Card,
  situation: Situation,
  step: LadderStep,
  why: string,
  record: RecoveryRecord | null,
  note: string | null = null,
): Promise<ClimbOutcome> {
  const slug = project.slug;
  // The rung it climbed last for this situation: a remedy the rescue chose early says so in its reason.
  const prior = d.store.last(slug, card.id, situation)?.step ?? null;
  if (step === "ask") {
    const question = note
      ? `${card.id} stopped for \`${situation}\`: ${why.slice(0, 300)} ${note} Retry it, or cancel it?`
      : `${card.id} stopped for \`${situation}\`: ${why.slice(0, 300)} A retry starts a fresh token budget. Retry it, or cancel it?`;
    // Recorded first: a failure below never asks twice.
    d.store.record(slug, card.id, situation, "ask", question);
    const retry = note ? "Retry the card" : "Retry with a fresh budget";
    await d.ask(project, card, question, [retry, "Cancel the card"]);
    d.note(slug, `${card.id} waits for the user's one answer: ${question}`);
    return { card: card.id, step, outcome: "asked", reason: question };
  }
  if (step === "rewrite") {
    const brief = rewriteBrief(card, situation, why);
    await d.rewrite(project, card, brief, record);
    // Recorded once applied: a rewrite that throws is climbed again at the next pass.
    d.store.record(slug, card.id, situation, "rewrite", `rewrote the brief after \`${situation}\`: ${why}`);
    (d.routine ?? d.note)(
      slug,
      `${card.id} was blocked for \`${situation}\`: the autopilot rewrote its brief and retried it.`,
    );
    return { card: card.id, step, outcome: "rewritten", reason: why };
  }
  if (step === "split") {
    const reason =
      prior === "rewrite"
        ? `${card.id} stayed blocked for \`${situation}\` after a rewritten brief: ${why}`
        : `${card.id} is blocked for \`${situation}\` and the rescue chose to split it: ${why}`;
    const r = await d.split(project, card, reason);
    if (r.ok) {
      d.store.record(slug, card.id, situation, "split", reason);
      d.note(slug, `${card.id} was blocked for \`${situation}\` again: the autopilot split it.`);
      return { card: card.id, step, outcome: "split", reason };
    }
    if (r.unsplittable) {
      // The card cannot be split: the heart gave it its final clean round on its branch, never a cancel (ADR 0117).
      d.store.record(slug, card.id, situation, "split", `${reason}. It cannot be split: ${r.reason}`);
      d.note(
        slug,
        `${card.id} was blocked for \`${situation}\` again and cannot be split: the autopilot gave it its final clean round.`,
      );
      return {
        card: card.id,
        step,
        outcome: "rewritten",
        reason: `${reason}. It cannot be split: ${r.reason}`,
      };
    }
    // No split holds: the last rung, in the same climb, so the card never waits on a split that cannot be made.
    return cancelCard(d, project, card, situation, `${reason}. It could not be split: ${r.reason}`);
  }
  return cancelCard(
    d,
    project,
    card,
    situation,
    prior === "split"
      ? `${card.id} stayed blocked for \`${situation}\` after a rewrite and a split: ${why}`
      : `${card.id} is blocked for \`${situation}\` and the approved remedy is to cancel it: ${why}`,
  );
}

async function cancelCard(
  d: LadderDeps,
  project: Project,
  card: Card,
  situation: Situation,
  reason: string,
): Promise<ClimbOutcome> {
  await d.cancel(
    project,
    card,
    `The autopilot (FIX-61) cancelled it: ${reason}. Its branch keeps the work; retry the card to take it up again.`,
  );
  d.store.record(project.slug, card.id, situation, "cancel", reason);
  d.note(project.slug, `${card.id} was cancelled by the autopilot: ${reason}`);
  return { card: card.id, step: "cancel", outcome: "cancelled", reason };
}
