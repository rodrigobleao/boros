import { type Card, type Project, RuntimeId } from "@boros/shared";
import { reviewReason } from "../../attempts/record";
import type { Db } from "../../db/database";
import type { QuotaWindow } from "../../feast/usage";
import { LOOP_CAP } from "../../feast/wakeups";
import { Git } from "../../git";
import { cardBrief } from "../../project/brief";
import { secondReviewerFamily } from "../../routing/resolve";
import type { SessionRoute, StartSession, TurnResult } from "../../sessions/manager";
import {
  type FangReport,
  type Finding,
  parseReviewerQuestion,
  parseVerdict,
  parseVerification,
  type ReviewFinding,
  type Verification,
} from "../../sessions/protocol";
import { SweepLedger } from "../../sweep/ledger";
import { triageRule } from "../../sweep/triage";
import { sessionTokens } from "../../usage-metrics/metrics";
import type { CheckedOutReferences } from "../ci-heal";
import { checkCriteria, proofSection } from "../proof";
import {
  batchedReview,
  confirmed,
  earlierSection,
  fixText,
  followUpsOf,
  mergeVerdicts,
  type OpenedCode,
  openedCode,
  ReviewLedger,
  recheck,
  recordOpened,
  reviewComment,
  settle,
  type TrackedFinding,
  touchedLines,
  triage,
  verifierList,
} from "../review";
import {
  anchorsGone,
  classLabel,
  type DeferredFinding,
  deferral,
  isEssential,
  normalisedClaim,
  plainPath,
  presentAnchor,
} from "../review-findings";
import type { CardRunner } from "../runner";
import { quotaFallbackNote, sameFamilyComment } from "./failover";
import { REVIEW_LOOP, reviewState } from "./loop-guard";
import {
  cannotSplit,
  finalRoundOf,
  finalRoundStop,
  type ReviewRoundFindings,
  rescueRound,
  roundsAppendix,
  roundsSummary,
  setFinalRound,
} from "./rescue-round";
import { CRASH_REASON, chewRestartMessage, freshSessionNote } from "./resume";
import { type ChewReview, errorText, type Outcome, QuotaParked, restartHead, withFacts } from "./support";

/** How many questions one review may ask before it must give its verdict with what it has (HEART-156). */
export const MAX_REVIEWER_QUESTIONS = 3;

/** Cards (project/card) waiting at the turn gate between review rounds, per runner (FIX-256). */
const atGate = new WeakMap<CardRunner, Set<string>>();

/**
 * The cards of this runner that wait at the turn gate between review rounds: nothing of theirs runs, so a restart
 * checkpoints them and they resume after it instead of holding the update back (FIX-256).
 */
export function reviewsAtGate(runner: CardRunner): ReadonlySet<string> {
  return atGate.get(runner) ?? new Set();
}

/** Wait while the turn gate is closed, with the card counted as waiting (see `reviewsAtGate`). */
export async function atReviewGate(runner: CardRunner, project: Project, card: Card): Promise<void> {
  const key = `${project.slug}/${card.id}`;
  const set = atGate.get(runner) ?? new Set<string>();
  atGate.set(runner, set);
  set.add(key);
  try {
    await runner.atTurnGate();
  } finally {
    set.delete(key);
  }
}

/** How many review rounds in a row without progress stop the card for a split (ADR 0107). */
export const STALLED_ROUNDS = 2;

/**
 * The identities of the blocking findings still open after a review round (ADR 0107): the review ledger's open
 * findings by their number (a finding keeps it across rounds, reworded or not, ADR 0092), and each other text the
 * round sent (a quick check that fails, a verdict that could not be read) as itself. Their count is what progress is
 * measured by: replacing old findings with as many new ones leaves it unchanged.
 */
export function openBlocking(tracked: readonly TrackedFinding[], sent: readonly string[]): Set<string> {
  const ids = new Set(tracked.filter((f) => f.state === "open").map((f) => `F${f.id}`));
  for (const text of sent) if (!/\[F\d+\]/.test(text)) ids.add(text);
  return ids;
}

/**
 * The confirmed findings a merge must never leave open (ADR 0107): open ones of an essential class (correctness,
 * security, acceptance, docs, or none given). The kinds ADR 0092 defers (tests, refactor, style) never hold a merge.
 */
export function mergeBlockers(tracked: readonly TrackedFinding[]): TrackedFinding[] {
  return tracked.filter((f) => f.state === "open" && isEssential(f));
}

/** What follows a review round that still requests changes (ADR 0107). */
export type RoundStep =
  | { kind: "fix"; by: "fang" | "rescue"; stalled: number }
  | { kind: "split"; stalled: number }
  | { kind: "cap" }
  | { kind: "budget"; used: number; budget: number };

/**
 * Decide what follows review round `round`, which left `open` blocking findings (ADR 0107, ADR 0117). The hard bounds
 * come first: the fixers' tokens reaching the card's budget, then `reviewRoundCap` rounds. A round makes progress when
 * its open findings fall below the previous round's (the first round always does); `STALLED_ROUNDS` rounds in a row
 * without it stop the card for a split. Otherwise the next fix runs: on the rescue role's model from round
 * `maxReviewRounds` on, or at once when the card reached that level before (ADR 0107). A low-risk card's fang still makes
 * every fix of a round that progressed, and the rescue level takes only a round that did not (ADR 0117). Pure.
 */
export function nextRoundStep(s: {
  risk: Card["risk"];
  round: number;
  open: number;
  previousOpen: number | null;
  stalled: number;
  maxReviewRounds: number;
  reviewRoundCap: number;
  rescueReached: boolean;
  tokensUsed: number;
  tokenBudget: number;
}): RoundStep {
  if (s.tokensUsed >= s.tokenBudget) return { kind: "budget", used: s.tokensUsed, budget: s.tokenBudget };
  if (s.round >= s.reviewRoundCap) return { kind: "cap" };
  const stalled = s.previousOpen !== null && s.open >= s.previousOpen ? s.stalled + 1 : 0;
  if (stalled >= STALLED_ROUNDS) return { kind: "split", stalled };
  const rescueLevel = s.rescueReached || s.round >= s.maxReviewRounds;
  // A low-risk card's fang fixes while its rounds progress; the rescue level only takes a round without progress.
  if (s.risk === "low") return { kind: "fix", by: rescueLevel && stalled > 0 ? "rescue" : "fang", stalled };
  return { kind: "fix", by: rescueLevel ? "rescue" : "fang", stalled };
}

/** Why the review loop stopped the card, and the cause it stops for (ADR 0107). */
export function roundsStop(
  step: Exclude<RoundStep, { kind: "fix" }>,
  round: number,
  opens: readonly number[],
  cap: number,
): { why: string; cause: "review_exhausted" | "budget_exhausted" } {
  const trail = opens.join(", ");
  if (step.kind === "budget")
    return {
      cause: "budget_exhausted",
      why: `The review rounds used the card's token budget (${step.used} of ${step.budget} tokens) after ${round} rounds, with blocking findings still open (${trail} after each round).`,
    };
  // At the cap the card is split like one whose rounds stalled (ADR 0117): triage reads the same words.
  if (step.kind === "cap")
    return {
      cause: "review_exhausted",
      why: `The review rounds reached quality.reviewRoundCap (${cap}) with blocking findings still open (${trail} after each round): boros splits the card into smaller cards, each reviewed in full.`,
    };
  // The wording is the one blocked-card triage reads as a scope too wide for one run: it splits the card.
  return {
    cause: "review_exhausted",
    why: `The review made no progress for ${step.stalled} rounds in a row (open blocking findings after each round: ${trail}): boros splits the card into smaller cards, each reviewed in full.`,
  };
}

const roundsKey = (project: string, card: string): string => `review-rounds:${project}/${card}`;

/** The review rounds a card took over all its runs (boros#1703): the digest groups merged cards by them. */
export function reviewRoundsOf(db: Pick<Db, "kvGet">, project: string, card: string): number {
  return Number(db.kvGet(roundsKey(project, card)) ?? 0) || 0;
}

/** Count one more review round of the card. */
function countReviewRound(db: Pick<Db, "kvGet" | "kvSet">, project: string, card: string): void {
  db.kvSet(roundsKey(project, card), String(reviewRoundsOf(db, project, card) + 1));
}

/** How many times a review that failed for a runtime error (not quota) is sent again before the run fails (FIX-253). */
export const MAX_REVIEW_ERRORS = 2;

/**
 * Thrown when the runtime refused a card's review for quota again within a minute of each of its last LOOP_CAP resumes
 * (boros#1298): the review round stops the card with cause `quota_loop`, never `crash`, so it retries after the reset.
 */
export class ReviewQuotaLoop extends Error {
  constructor(cardId: string) {
    super(
      `The runtime refused ${cardId}'s review for quota again within a minute of each of its last ${LOOP_CAP} resumes: its work is kept on its branch.`,
    );
  }
}

/** The review's quota loop as a value, so the round can stop the card for it; any other error goes on. */
function quotaLooped<T>(review: Promise<T>): Promise<T | ReviewQuotaLoop> {
  return review.catch((e: unknown) => {
    if (e instanceof ReviewQuotaLoop) return e;
    throw e;
  });
}

/** A review cut short by the card's cancel while it waited: the round's caller sees the cancel and stops. */
const CANCELLED_REVIEW: ChewReview = { kind: "unread", text: "The review stopped: the card was cancelled." };

/** How a reviewer is told it may ask instead of judging blind (HEART-156). */
export const REVIEWER_QUESTION_NOTE =
  'If you cannot judge the change without an answer from the boros chat, end with a boros-question block instead of the verdict (```boros-question\n{"question": "…"}\n```): the answer comes back to you, then you give your verdict.';

/** What a reviewer is told when nobody answered its question in time, or it asked too often. */
export const NO_REVIEWER_ANSWER =
  "No answer came for your question. Judge with what you have and finish with the boros-verdict block.";

/**
 * How one reviewer session runs. The second reviewer of a dual first review (boros#1522) avoids the first reviewer's
 * family, matches no review rule (the rule chose the first), never resumes after a restart and opens no review phase
 * of its own (the first one's covers both).
 */
export interface ChewOptions {
  second?: { avoidFamily: string };
  /** Told where the reviewer runs as soon as its session starts. */
  started?: (route: SessionRoute | null) => void;
  /**
   * Asked when the runtime refuses the reviewer's turn for quota (boros#1533): true while the other reviewer of a dual
   * first review can still give the round its review, and then this reviewer leaves (ReviewerDropped) instead of
   * waiting or moving to another AI.
   */
  leaveOnQuota?: () => boolean;
}

/**
 * A reviewer of a dual first review that left without a review (boros#1533): refused for quota while the other one
 * reviews, or its session landed on the first reviewer's family because the other family became unusable meanwhile.
 * The round goes on with the other reviewer; it is never a failure.
 */
export class ReviewerDropped extends Error {}

/** The reviewers of a dual first review in words (boros#1522), for the round's review on the pull request. */
export function reviewersText(first: SessionRoute | null, second: SessionRoute | null): string {
  const who = (r: SessionRoute | null) => (r ? `\`${r.ai}\` (${r.family})` : "an unknown AI");
  return `Two reviewers read the whole diff: ${who(first)} and ${who(second)}.`;
}

/** A first review of a dual-review risk as one (boros#1522): the review, extra text for the fang, and who reviewed. */
export interface DualReview {
  review: ChewReview;
  /** A reviewer whose verdict could not be read, while the other's could: its text still reaches the fang. */
  unread: string[];
  /** Who reviewed, when two reviewers did; absent when one reviewer gave the round its review (boros#1533). */
  reviewers?: string;
}

/** How a reviewer of a dual first review ended: its review, or none (it left, or failed). */
type Leg = { kind: "review"; review: ChewReview } | { kind: "dropped" } | { kind: "failed" };

/** The reviewer (chew), the review round of a card run and the verifier of its findings (ADR 0048). */
export class RunnerReviewing {
  /** Run the reviewer; its verdict, or its text when the verdict block cannot be read. */
  async chew(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    /** The fang whose work is reviewed: the review goes to another family than its AI's when one is eligible. */
    fangSession?: string,
    opts: ChewOptions = {},
  ): Promise<ChewReview> {
    const second = opts.second ?? null;
    // Fetched first: the reviewer cannot fetch, and judges the branch against what the default branch is now. A second
    // reviewer starts once the first one's session has, after its fetch: it reads the same refs without fetching again.
    const facts = await this.relatedFacts(project, card, worktree, { fetch: !second });
    const diff = await new Git(worktree).run("diff", `${base}...HEAD`);
    const fang = fangSession ? this.d.sessions.route(fangSession) : null;
    const runtime = RuntimeId.safeParse(fang?.runtime);
    const spec: StartSession = {
      project: project.slug,
      kind: "chew",
      role: "chew",
      risk,
      title: second ? `Second review of ${card.id}` : `Review ${card.id}`,
      cardId: card.id,
      cwd: worktree,
      level: "investigator",
      instructions: this.d.instructions.chew(facts ? `${brief}\n\n${facts}` : brief, diff),
      readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
      skillDirs: [],
      allowWebSearch: false,
      avoidFamily: second ? second.avoidFamily : (fang?.family ?? null),
      // The review rules (#1280) match the implementer's runtime, model and family.
      author:
        !second && fang && runtime.success
          ? { runtime: runtime.data, model: fang.model, family: fang.family }
          : null,
    };
    // A review the heart's restart cut short resumes, with what the reviewer had already read and found.
    const previous = second ? null : this.resumable.interrupted("chew", project.slug, card.id, worktree);
    const chew = this.d.sessions.start(
      previous ? { ...spec, id: previous.session, resume: previous.runtimeSessionId } : spec,
    );
    // A reviewer that started past a runtime that does not open queued a rest notice: tell it now, not at a later turn.
    this.tellRests(project);
    if (!second) this.resumable.remember("chew", project.slug, card.id, chew.id, worktree);
    opts.started?.(this.d.sessions.route(chew.id));
    // The review is a phase of its own (HEART-165): a quota wait inside it is another, and it ends however it ends.
    const endReview = second
      ? () => {}
      : this.phases.open(project.slug, card.id, "review", this.phaseWho(chew.id));
    const leave = opts.leaveOnQuota;
    try {
      // The other family became unusable between choosing the reviewers and starting this one (boros#1533): the
      // session landed on the first reviewer's family, so it leaves before its first turn.
      const landed = this.d.sessions.route(chew.id);
      if (second && (!landed || landed.family === second.avoidFamily))
        throw new ReviewerDropped(`${card.id}'s second reviewer found no other family`);
      const ask = `Review the change now. Finish with the boros-verdict block.\n\n${REVIEWER_QUESTION_NOTE}`;
      const reason = this.restarts.get(`${project.slug}/${card.id}`) ?? CRASH_REASON;
      let turn = await this.sendHeld(
        project,
        card,
        chew.id,
        previous ? chewRestartMessage(reason, await restartHead(worktree, null, base)) : ask,
      );
      if (turn.resumeRefused) {
        await this.d.backend
          .comment(project, card, freshSessionNote("chew", reason))
          .catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
          );
        this.d.sessions.end(chew.id);
        this.d.sessions.start({ ...spec, id: chew.id });
        turn = await this.sendHeld(project, card, chew.id, ask);
      }
      // A refused or failed review is never the review (FIX-253): it moves to the next AI, waits for the quota, or
      // runs again, until a turn is accepted.
      const accepted = await this.reviewAccepted(project, card, chew.id, worktree, turn, ask, leave);
      if (!accepted) return CANCELLED_REVIEW;
      turn = accepted;
      const reviewer = this.d.sessions.route(chew.id);
      // A second reviewer's route compares it with the first reviewer, not the author: it never posts the note.
      if (reviewer?.sameFamily && !second) {
        await this.d.backend
          .comment(project, card, sameFamilyComment(reviewer))
          .catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
          );
      }
      // A reviewer that asked a question waits for its answer (reply_reviewer, or the user in its tab; HEART-156).
      for (let asked = 0; ; asked++) {
        const question = parseReviewerQuestion(turn.text);
        if (!question) break;
        // The wait for an answer is no review time (HEART-165): the review's phase ends and starts again after it.
        const resume = this.phases.pause(project.slug, card.id);
        const answer = await (asked < MAX_REVIEWER_QUESTIONS
          ? this.reviewerAnswer(project, card, chew.id, question)
          : Promise.resolve(null)
        ).finally(resume);
        if (this.cancelledWhy(project, card)) return CANCELLED_REVIEW;
        const next =
          answer === null
            ? NO_REVIEWER_ANSWER
            : `Answer to your question, from the boros chat:\n\n${answer}\n\nFinish with the boros-verdict block.`;
        const answered = await this.reviewAccepted(
          project,
          card,
          chew.id,
          worktree,
          await this.sendHeld(project, card, chew.id, next),
          next,
          leave,
        );
        if (!answered) return CANCELLED_REVIEW;
        turn = answered;
      }
      const review = turn.text;
      let verdict = parseVerdict(review);
      if (!verdict) {
        const finish = "Finish with the boros-verdict block.";
        const finished = await this.reviewAccepted(
          project,
          card,
          chew.id,
          worktree,
          await this.sendHeld(project, card, chew.id, finish),
          finish,
          leave,
        );
        if (!finished) return CANCELLED_REVIEW;
        turn = finished;
        verdict = parseVerdict(turn.text);
      }
      if (verdict) return { kind: "verdict", verdict, diff };
      // Never lose the review: its findings may be in the text even when the verdict block cannot be read.
      const text = review.trim().slice(0, 8_000);
      return {
        kind: "unread",
        text: text
          ? `The reviewer's verdict could not be read. Its review follows; address what it asks:\n${text}`
          : "The reviewer did not produce a verdict.",
      };
    } finally {
      endReview();
      this.d.sessions.end(chew.id);
      if (!second) this.resumable.forget("chew", project.slug, card.id);
    }
  }

  /**
   * The first review of a dual-review risk (boros#1522, boros#1533): two reviewers of different families, each on the
   * whole diff, at once, when the routing matrix's review row has two usable families. The second starts as soon as
   * the first's session has its AI, and only when another family is usable then (secondReviewerFamily): with one
   * family usable the first reviewer reviews alone and no second session starts. Their verdicts are merged and
   * deduplicated (mergeVerdicts). A reviewer that leaves without a review (refused for quota while the other one
   * reviews, or whose session landed on the first one's family because the other became unusable meanwhile) leaves
   * the round to the other one; a second reviewer that fails leaves the first one's review, with a note; a failure of
   * the first fails the round as a single review would. When neither gave a review, one reviewer reviews as usual.
   */
  async dualChew(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    fangSession: string,
  ): Promise<DualReview> {
    let firstRoute: SessionRoute | null = null;
    let secondRoute: SessionRoute | null = null;
    // Whether each reviewer may still give the round its review: one refused for quota leaves only while the other
    // may, so the two never both leave.
    const live = { first: true, second: false };
    let tellStarted: (route: SessionRoute | null) => void = () => {};
    const started = new Promise<SessionRoute | null>((resolve) => {
      tellStarted = resolve;
    });
    const leg = (who: "first" | "second", review: Promise<ChewReview>): Promise<Leg> =>
      review.then(
        (r): Leg => ({ kind: "review", review: r }),
        (e: unknown): Leg => {
          live[who] = false;
          if (e instanceof ReviewerDropped) return { kind: "dropped" };
          if (who === "first" || e instanceof ReviewQuotaLoop) throw e;
          this.d.notify("heart.problem", `The second reviewer of ${card.id} failed`, errorText(e));
          return { kind: "failed" };
        },
      );
    const first = leg(
      "first",
      this.chew(project, card, risk, worktree, base, brief, fangSession, {
        started: (route) => {
          firstRoute = route;
          tellStarted(route);
        },
        leaveOnQuota: () => {
          if (!live.second) return false;
          live.first = false;
          return true;
        },
      }),
    );
    // A first review that ends before its session started (it threw) never leaves the second one waiting.
    first.then(
      () => tellStarted(null),
      () => tellStarted(null),
    );
    const firstFamily = (await started)?.family ?? null;
    const other =
      firstFamily !== null && live.first
        ? secondReviewerFamily(this.d.settings.get(), risk, firstFamily, {
            cooling: (e) => this.d.sessions.cooldowns.cooling(e.id),
            restingUntil: (e) => this.d.sessions.cooldowns.until(e.id),
          })
        : null;
    let second: Promise<Leg> = Promise.resolve({ kind: "dropped" });
    if (firstFamily !== null && other !== null) {
      live.second = true;
      second = leg(
        "second",
        this.chew(project, card, risk, worktree, base, brief, fangSession, {
          second: { avoidFamily: firstFamily },
          started: (route) => {
            secondRoute = route;
          },
          leaveOnQuota: () => {
            if (!live.first) return false;
            live.second = false;
            return true;
          },
        }),
      );
    }
    // Both reviewers end before the round goes on: a first reviewer that failed fails it only once the second one's
    // session is over, never while it still works in the card's worktree.
    const [one, two] = await Promise.allSettled([first, second]);
    if (one.status === "rejected") throw one.reason;
    if (two.status === "rejected") throw two.reason;
    const a = one.value;
    const b = two.value;
    if (a.kind === "review" && b.kind === "review") {
      const reviewers = reviewersText(firstRoute, secondRoute);
      const one = a.review;
      const two = b.review;
      if (one.kind === "verdict" && two.kind === "verdict")
        return {
          review: { ...one, verdict: mergeVerdicts(one.verdict, two.verdict) },
          unread: [],
          reviewers,
        };
      if (one.kind === "verdict")
        return { review: one, unread: two.kind === "unread" ? [two.text] : [], reviewers };
      if (two.kind === "verdict") return { review: two, unread: [one.text], reviewers };
      return { review: one, unread: [], reviewers };
    }
    if (b.kind === "failed" && a.kind === "review")
      this.d.tell(
        project.slug,
        fangSession,
        "The second reviewer failed: this round has the first one's review.",
      );
    if (a.kind === "review") return { review: a.review, unread: [] };
    if (b.kind === "review") return { review: b.review, unread: [] };
    // Neither reviewer gave a review (one left for quota, the other failed): one reviewer reviews as usual.
    return {
      review: await this.chew(project, card, risk, worktree, base, brief, fangSession),
      unread: [],
    };
  }

  /**
   * The reviewer's turn as the runtime accepted it (FIX-253). A turn it refused or failed is never the review, so it
   * never reaches the fang as findings: an AI that could not review hands the review to the next eligible one
   * (ADR 0031), its session noting the quota window when that was the reason; a refusal for quota with no eligible AI
   * left waits like the fang's (until the reset or the next `feast.quotaRetryMinutes` try, whichever comes first) and
   * the same message goes again, and a quota loop throws ReviewQuotaLoop; any other runtime error is sent again, up to
   * MAX_REVIEW_ERRORS times, after which the run fails with that error. Null when the card was cancelled meanwhile.
   */
  async reviewAccepted(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    first: TurnResult,
    text: string,
    /** A reviewer of a dual first review leaves on a quota refusal while the other one reviews (boros#1533). */
    leaveOnQuota?: () => boolean,
  ): Promise<TurnResult | null> {
    let turn = first;
    let sentAt = this.clock().getTime();
    let paused: { window: QuotaWindow; since: Date } | null = null;
    let failures = 0;
    for (;;) {
      if (!turn.isError) {
        if (paused) {
          this.d.wakeups?.clear(project.slug, card.id);
          this.quotaBack(project, sessionId, paused);
        }
        return turn;
      }
      if (this.cancelledWhy(project, card)) return null;
      if (turn.quota && leaveOnQuota?.())
        throw new ReviewerDropped(`${card.id}'s reviewer was refused for quota while the other one reviews`);
      const switched = turn.unavailable
        ? await this.failOver(project, card, sessionId, turn.unavailable)
        : null;
      if (switched) {
        // The next AI reviews: the same message goes to it.
        if (turn.quota) this.d.tell(project.slug, sessionId, quotaFallbackNote(switched, turn.quota));
      } else if (turn.quota) {
        const firstPause = paused === null;
        paused ??= { window: turn.quota.window === "weekly" ? "weekly" : "session", since: this.clock() };
        const waited = await this.waitForQuota(project, card, sessionId, worktree, turn.quota, {
          first: firstPause,
          turnMs: this.clock().getTime() - sentAt,
          tokens: turn.tokens,
        });
        if (waited === "cancelled") return null;
        if (waited === "loop") {
          // Its retry waits for the reset of the window that refused last, not of an earlier one (ADR 0086).
          this.d.wakeups?.refusedOn(
            project.slug,
            card.id,
            turn.quota.runtime ?? this.d.sessions.get(sessionId)?.runtime ?? null,
            turn.quota.window,
          );
          throw new ReviewQuotaLoop(card.id);
        }
      } else if (++failures > MAX_REVIEW_ERRORS) {
        throw new Error(`${card.id}'s review failed ${failures} times: ${turn.text.trim().slice(0, 300)}`);
      }
      sentAt = this.clock().getTime();
      turn = await this.sendHeld(project, card, sessionId, text);
    }
  }

  /**
   * Wait for the answer to a reviewer's question (HEART-156): the reviewer waits like a fang that asked, and
   * reply_reviewer or the user's message in its tab answers it. The wait ends with null after the supervision's stall
   * time, or when the card is cancelled: a review never waits for the user for good.
   */
  async reviewerAnswer(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    question: string,
  ): Promise<string | null> {
    const waitMs = this.d.settings.get().supervision.stallMinutes * 60_000;
    if (waitMs <= 0) return null;
    this.questions.set(sessionId, question);
    this.d.sessions.setState(sessionId, "waiting_user");
    this.d.tell(project.slug, sessionId, `The reviewer waits for an answer: ${question}`);
    this.d.notify(
      "card.needs_decision",
      `${card.id}'s reviewer asks`,
      `${question}\n\nAnswer in the reviewer's tab, or with the head's reply_reviewer.`,
      `/p/${project.slug}/fang/${card.id}`,
    );
    const until = Date.now() + waitMs;
    try {
      return await new Promise<string | null>((resolve) => {
        const timer = setInterval(
          () => {
            if (Date.now() < until && !this.cancelledWhy(project, card)) return;
            clearInterval(timer);
            this.replyWaiters.delete(sessionId);
            resolve(null);
          },
          Math.min(1_000, waitMs),
        );
        this.replyWaiters.set(sessionId, (text) => {
          clearInterval(timer);
          resolve(text);
        });
      });
    } finally {
      this.questions.delete(sessionId);
    }
  }

  /** The reviewer session of a running card that waits for an answer (HEART-156), or null. */
  reviewerWaiting(this: CardRunner, project: string, cardId: string): string | null {
    for (const sessionId of this.questions.keys()) {
      const info = this.d.sessions.get(sessionId);
      if (
        info?.kind === "chew" &&
        info.project === project &&
        info.cardId === cardId &&
        this.replyWaiters.has(sessionId)
      )
        return sessionId;
    }
    return null;
  }

  /**
   * The review of a card run (ADR 0107): while the reviewer's findings send the card back, they are fixed and reviewed
   * again, as long as the rounds make progress (the open blocking findings, counted by identity, fall). The fang fixes
   * the first `quality.maxReviewRounds` reviews; later fixes, and every fix of a card that reached that level before,
   * run on the rescue role's model. Two rounds in a row without progress stop the card for a split; the card's token
   * budget and `quality.reviewRoundCap` always end the loop. Each round's fix is committed, and pushed when `push` is
   * set.
   */
  async reviewRounds(
    this: CardRunner,
    r: {
      project: Project;
      card: Card;
      risk: Card["risk"];
      worktree: string;
      base: string;
      branch: string;
      hasRemote: boolean;
      fang: string;
      references: CheckedOutReferences;
      pr: number;
      push: boolean;
      /**
       * Rebase the branch onto this default branch before each round (early integration, ADR 0062), so the reviewer
       * reads the change as it would merge. Absent: rounds review the branch where it is.
       */
      integrate?: { base: string; defaultBranch: string };
      /** The fang's criteria map (HEART-115), added to the reviewer's brief. */
      proof?: string;
      /**
       * The heart's lint and typecheck of the touched packages (HEART-170): run beside each review round until a round
       * finds them passing, with the failures sent to the fang as findings.
       */
      quickChecks?: (changed: string[]) => Promise<string[]>;
      /** The files the card changed, for `quickChecks`. */
      changed?: string[];
    },
  ): Promise<
    { kind: "approved"; rounds: number; report: FangReport | null } | { kind: "stopped"; outcome: Outcome }
  > {
    const { project, card, risk, worktree, base, fang } = r;
    const wt = new Git(worktree);
    const stopped = (outcome: Outcome) => ({ kind: "stopped" as const, outcome });
    let report: FangReport | null = null;
    const asked: ReviewRoundFindings[] = [];
    // A card retried after an exhausted review starts at the rescue level it reached (HEART-112, ADR 0107).
    const retry = this.retryOf(project.slug, card.id);
    const pickedUp = retry?.cause === "review_exhausted";
    let checked = r.quickChecks === undefined;
    let proof = r.proof ?? "";
    /** The previous round's review result, for the fix and review loop (boros#1425). */
    let lastReview: string | null = null;
    /** Open blocking findings after each review of this run, and how many rounds in a row made no progress (ADR 0107). */
    const opens: number[] = [];
    let stalled = 0;
    /** The sessions that fixed this run's reviews: their tokens count against the card's budget. */
    const fixers: string[] = [fang];
    let rescues = 0;
    let rescueAi: string | null = null;
    /** Whether this run gave the card its final clean round (ADR 0117): the review after it is the last. */
    let finalRan = false;
    for (let round = 1; ; round++) {
      if (this.cancelledWhy(project, card))
        return stopped(await this.cancelled(project, card, fang, worktree));
      // A round on the same commit after the same review result made no progress: it waits, then blocks.
      const looped = await this.loopGate(project, card, REVIEW_LOOP, {
        commit: await this.headOf(worktree),
        ci: null,
        review: lastReview,
      });
      if (this.cancelledWhy(project, card))
        return stopped(await this.cancelled(project, card, fang, worktree));
      if (looped !== null)
        return stopped(await this.stop(project, card, fang, worktree, looped, "no_progress_loop"));
      await atReviewGate(this, project, card);
      const ready = await this.integrateRound(r);
      if (ready) return ready;
      // The card may have changed while the fang worked (a widened scope, new criteria): review the current one.
      const reviewBrief = withFacts(
        cardBrief(
          project,
          { ...this.current(project, card), risk },
          { references: r.references, preyDir: this.d.preyDir },
        ),
        proof,
      );
      const widened = await this.scopeSections(project, card, worktree, base);
      // Started with the review, never before it: they run at the same time (HEART-170).
      const checking =
        !checked && r.quickChecks
          ? r.quickChecks(r.changed ?? []).catch((e: unknown) => {
              this.d.tell(project.slug, fang, `Could not run the quick checks: ${errorText(e)}`);
              return [] as string[];
            })
          : null;
      const reviewed = await quotaLooped(
        this.reviewRound(
          project,
          card,
          risk,
          worktree,
          base,
          widened ? `${reviewBrief}\n\n${widened}` : reviewBrief,
          r.pr,
          fang,
          round,
        ),
      ).finally(() => checking);
      if (!(reviewed instanceof ReviewQuotaLoop)) countReviewRound(this.d.db, project.slug, card.id);
      // A cancel that came while the checks finished wins over the quota loop's stop (ADR 0040).
      if (this.cancelledWhy(project, card))
        return stopped(await this.cancelled(project, card, fang, worktree));
      if (reviewed instanceof ReviewQuotaLoop)
        return stopped(await this.stop(project, card, fang, worktree, reviewed.message, "quota_loop"));
      const failures = checking ? await checking : [];
      if (checking && failures.length === 0) checked = true;
      const findings = [
        ...reviewed,
        ...failures.map(
          (f) =>
            `The heart ran the checks again and they fail (a failure you cannot fix within your write scope: report_bug): ${f}`,
        ),
      ];
      const key = { project: project.slug, card: card.id, pr: r.pr };
      const ledger = new ReviewLedger(this.d.db);
      // No path merges while a confirmed essential finding is open (ADR 0107): it goes back to the fixer instead. A
      // review that sends nothing resolves its own open findings (`settle`), so this is a backstop for one left open.
      if (findings.length === 0) {
        const blockers = mergeBlockers(ledger.list(key));
        if (blockers.length === 0) return { kind: "approved", rounds: round, report };
        findings.push(...blockers.map(fixText));
      }
      lastReview = reviewState(findings);
      // The fix turn is a new turn: with a self-update due it waits here, where a restart can checkpoint it (FIX-256).
      await atReviewGate(this, project, card);
      asked.push({ round, findings });
      this.attempts.reviewed(project.slug, card.id, reviewReason(round, findings));
      const open = openBlocking(ledger.list(key), findings).size;
      const quality = this.d.settings.get().quality;
      const step = nextRoundStep({
        risk,
        round,
        open,
        previousOpen: opens.at(-1) ?? null,
        stalled,
        maxReviewRounds: quality.maxReviewRounds,
        reviewRoundCap: quality.reviewRoundCap,
        rescueReached: pickedUp,
        tokensUsed: fixers.reduce((sum, id) => sum + (sessionTokens(this.d.db, id) ?? 0), 0),
        tokenBudget: this.budgetOf(project, this.current(project, card)),
      });
      opens.push(open);
      const stopWith = async (why: string, cause: "review_exhausted" | "budget_exhausted") =>
        stopped(
          await this.stop(
            project,
            card,
            fang,
            worktree,
            `${why}\n\n${roundsSummary(asked, rescueAi)}`,
            cause,
            [],
            roundsAppendix(asked),
          ),
        );
      // A card that cannot be split gets one final clean round instead of a split (ADR 0117): when its review still
      // asks for changes, it goes to the digest. The budget still ends the loop first: a budget step skips every
      // final-round branch and stops the card for budget_exhausted below.
      const final = finalRoundOf(this.d.db, project.slug, card.id);
      const unsplittable =
        step.kind === "split" || step.kind === "cap" || final === "due"
          ? cannotSplit(this.d.db, project.slug, this.current(project, card))
          : null;
      if (finalRan && step.kind !== "budget")
        return stopWith(
          finalRoundStop(
            unsplittable ?? cannotSplit(this.d.db, project.slug, this.current(project, card)) ?? "unknown",
            opens,
          ),
          "review_exhausted",
        );
      if (step.kind !== "budget" && unsplittable !== null && final === "spent")
        return stopWith(finalRoundStop(unsplittable, opens), "review_exhausted");
      if (step.kind !== "budget" && unsplittable !== null) {
        this.d.notify(
          "card.review_changes",
          `${card.id}: review asked for changes`,
          findings.slice(0, 3).join("; "),
          `/p/${project.slug}`,
        );
        // Spent before the session starts, like the rescue level: a restart never gives a second final round.
        setFinalRound(this.d.db, project.slug, card.id, "spent");
        let rescued: Awaited<ReturnType<typeof rescueRound>>;
        try {
          // Only the open findings: the last round's.
          rescued = await rescueRound(this, {
            ...r,
            rounds: asked.slice(-1),
            earlier: null,
            round: round + 1,
            final: true,
          });
        } catch (e) {
          // Parked for a far quota reset, the round did no work: it is given back (as the rescue level is, boros#1298).
          if (e instanceof QuotaParked) setFinalRound(this.d.db, project.slug, card.id, final);
          throw e;
        }
        if (rescued.kind === "stopped") return rescued;
        finalRan = true;
        rescueAi = rescued.ai;
        fixers.push(rescued.session);
        if (this.cancelledWhy(project, card))
          return stopped(await this.cancelled(project, card, fang, worktree));
        report = rescued.report;
        this.disputeFindings(project, card, r.pr, fang, report);
        proof = await this.refreshProof(project, card, worktree, proof, report);
        continue;
      }
      if (step.kind !== "fix") {
        const { why, cause } = roundsStop(step, round, opens, quality.reviewRoundCap);
        return stopWith(why, cause);
      }
      stalled = step.stalled;
      this.d.notify(
        "card.review_changes",
        `${card.id}: review asked for changes`,
        findings.slice(0, 3).join("; "),
        `/p/${project.slug}`,
      );
      // The rescue level, once reached, stays for every later round and run of the card (ADR 0107).
      // A low-risk card's fang fixes while its rounds progress, whatever level it reached before (ADR 0117).
      const byRescue =
        step.by === "rescue" ||
        ((risk !== "low" || step.stalled > 0) &&
          (this.d.recovery?.rescueUsed(project.slug, card.id) ?? false));
      if (byRescue) {
        const rescued = await rescueRound(this, {
          ...r,
          rounds: asked,
          earlier: pickedUp && rescues === 0 ? (retry?.blocked ?? null) : null,
          round: round + 1,
        });
        if (rescued.kind === "stopped") return rescued;
        rescues++;
        rescueAi = rescued.ai;
        fixers.push(rescued.session);
        if (this.cancelledWhy(project, card))
          return stopped(await this.cancelled(project, card, fang, worktree));
        report = rescued.report;
        this.disputeFindings(project, card, r.pr, fang, report);
        proof = await this.refreshProof(project, card, worktree, proof, report);
        continue;
      }
      this.d.sessions.setPhase(fang, "fix");
      report = await this.converse(
        project,
        card,
        fang,
        worktree,
        withFacts(
          `The review requested changes. Address every finding, then finish with the boros-report block:\n${findings.map((f, i) => `${i + 1}. ${f}`).join("\n")}`,
          await this.relatedFacts(project, card, worktree),
        ),
        "fix",
      );
      if (!report || this.cancelledWhy(project, card))
        return stopped(await this.cancelled(project, card, fang, worktree));
      await this.followUp(project, card, report.findings, fang, worktree, base);
      const fixed = await this.fixDocDrift(project, card, fang, worktree, base, report);
      if (!fixed || this.cancelledWhy(project, card))
        return stopped(await this.cancelled(project, card, fang, worktree));
      report = fixed;
      this.disputeFindings(project, card, r.pr, fang, report);
      if (report.status !== "done")
        return stopped(
          await this.stop(project, card, fang, worktree, report.summary, this.blockCause(report)),
        );
      await this.recordDecisions(project, card, report, fang);
      this.keepLessons(project, card, report);
      await wt.commitAll(`fix(${card.id}): address review findings`);
      proof = await this.refreshProof(project, card, worktree, proof, report);
      if (r.hasRemote && r.push) await wt.push(r.branch, { rewritten: true });
    }
  }

  /**
   * The criteria map the next review reads (boros#1273): the report's latest `criteria`, checked against the committed
   * tree. Without a replacement, or when none of it holds, the previous map stays.
   */
  async refreshProof(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    previous: string,
    report: FangReport | null,
  ): Promise<string> {
    if (report?.criteria === undefined) return previous;
    const { acceptance } = this.current(project, card);
    const map = await checkCriteria(new Git(worktree), acceptance, report.criteria);
    return map.entries.length === 0 ? previous : proofSection(acceptance, map.entries);
  }

  /**
   * Before a review round: bring the branch onto the default branch as it is now (ADR 0062), so the reviewer's diff is
   * taken against what the branch sits on. Null when the round can start; the stop otherwise.
   */
  async integrateRound(
    this: CardRunner,
    r: Parameters<CardRunner["reviewRounds"]>[0],
  ): Promise<{ kind: "stopped"; outcome: Outcome } | null> {
    if (!r.integrate) return null;
    const step = await this.integrate(r.project, r.card, r.fang, r.worktree, {
      ...r.integrate,
      hasRemote: r.hasRemote,
    });
    if (step.kind === "stopped") return step;
    if (step.moved && r.hasRemote && r.push) await new Git(r.worktree).push(r.branch, { rewritten: true });
    return null;
  }

  /** Record the findings the fang disputes in its report: the next review decides them. */
  disputeFindings(
    this: CardRunner,
    project: Project,
    card: Card,
    pr: number,
    fangId: string,
    report: FangReport,
  ): void {
    const ledger = new ReviewLedger(this.d.db);
    const disputed = ledger.dispute({ project: project.slug, card: card.id, pr }, report.disputes ?? []);
    if (disputed.length > 0)
      this.d.tell(
        project.slug,
        fangId,
        `Disputed ${disputed.map((f) => `F${f.id}`).join(", ")}: the next review decides.`,
      );
  }

  /**
   * One review round of a card run (ADR 0048). Resolves with the findings that send the card back to its fang:
   * blocking ones that cite evidence or a rule and that the verifier confirmed. They are tracked across rounds
   * (HEART-103): a resolved one is not raised again unless it regressed, and an earlier one whose quoted code is gone
   * is resolved. After a pull request's first review, new findings that are not essential (not correctness, security
   * or acceptance) are deferred to the sweep ledger instead of sending the card back (boros#1279, ADR 0092). The round
   * posts one review on the pull request, anchored to lines, with nits and set-aside findings; pre-existing problems
   * become follow-up cards. An unreadable verdict still goes to the fang as text, so no change merges unreviewed.
   */
  async reviewRound(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    pr: number,
    fangId: string,
    round: number,
  ): Promise<string[]> {
    const ledger = new ReviewLedger(this.d.db);
    const key = { project: project.slug, card: card.id, pr };
    const earlier = ledger.list(key);
    const told = earlierSection(earlier);
    const reviewBrief = told ? `${brief}\n\n${told}` : brief;
    // A medium or high risk pull request's first review has two reviewers of different families when two are usable
    // (boros#1522, boros#1533): later rounds have one.
    const dual =
      round === 1 && earlier.length === 0 && this.d.settings.get().quality.dualReviewRisks.includes(risk)
        ? await this.dualChew(project, card, risk, worktree, base, reviewBrief, fangId)
        : null;
    const review =
      dual?.review ?? (await this.chew(project, card, risk, worktree, base, reviewBrief, fangId));
    if (review.kind === "unread") return [review.text];
    const previousHead = ledger.lastHead(key);
    const head = await new Git(worktree).head();
    ledger.setHead(key, head);
    const { raised, repeated } = recheck(review.verdict, earlier);
    const split = deferral(round === 1 && earlier.length === 0, raised);
    // A finding the heart cannot file durably is not deferred: it takes the path it takes on a first review.
    const filing = await this.deferFindings(project, card, round, split.deferred);
    const sorted = triage(review.verdict.verdict, [...split.kept, ...filing.kept]);
    const verified =
      sorted.blocking.length > 0
        ? confirmed(
            sorted.blocking,
            await this.verify(project, card, risk, worktree, brief, review.diff, sorted.blocking),
          )
        : { confirmed: [], rejected: [] };
    const read = committedFile(worktree);
    const gone = await anchorsGone(earlier, review.verdict, raised, read);
    const settled = settle(earlier, round, {
      verdict: review.verdict,
      ...verified,
      deferred: filing.deferred,
      anchorsGone: gone,
    });
    // What each open finding quotes of the committed code is its anchor, checked in the next rounds.
    const changed = await Promise.all(
      settled.changed.map(async (f) => {
        const path = plainPath(f.file);
        if ((f.state !== "open" && f.state !== "disputed") || !path || !f.evidence) return f;
        const anchor = presentAnchor(f.evidence, await read(path));
        return anchor.length > 0 ? { ...f, anchor } : f;
      }),
    );
    ledger.save(key, changed);
    await this.recordOpenedFindings(key, worktree, round, earlier, previousHead, [
      ...settled.sent,
      ...settled.deferred,
    ]);
    const followUps = followUpsOf(sorted.preExisting);
    if (followUps.filed.length > 0)
      // Pre-existing problems are not this change's drift: none is refused, and none starts a round (ADR 0048).
      await this.followUp(project, card, followUps.filed, fangId, worktree, base, "none", false);
    const posted = batchedReview({
      round,
      diff: review.diff,
      sent: settled.sent,
      resolved: settled.resolved,
      repeated,
      deferred: settled.deferred,
      nits: sorted.nits,
      ...(dual?.reviewers ? { reviewers: dual.reviewers } : {}),
      notes: reviewComment({
        nits: sorted.nits,
        unsupported: sorted.unsupported,
        rejected: verified.rejected,
        unfiled: followUps.unfiled,
      }),
    });
    if (posted)
      await this.d.backend
        .reviewPullRequest(project, card, pr, { ...posted, commit: head })
        .catch((e: unknown) =>
          this.d.notify("heart.problem", `Could not review ${card.id}'s pull request`, errorText(e)),
        );
    const set = sorted.unsupported.length + verified.rejected.length;
    if (set > 0)
      this.d.tell(
        project.slug,
        fangId,
        `Set aside ${set} review finding(s): ${sorted.unsupported.length} without evidence or a rule, ${verified.rejected.length} the verifier did not confirm. They are on the pull request.`,
      );
    if (settled.deferred.length > 0)
      this.d.tell(
        project.slug,
        fangId,
        `Deferred ${settled.deferred.length} new review finding(s) that are not essential: ${settled.deferred.map((f) => `F${f.id} ${f.why ?? ""}`).join("; ")}.`,
      );
    return [...settled.sent.map(fixText), ...(dual?.unread ?? [])];
  }

  /**
   * Record the findings this round opened for the metrics (boros#1522): on the first review, or after it in code the
   * fix since the earlier review changed or left alone (`git diff <earlier review's commit> HEAD`).
   */
  async recordOpenedFindings(
    this: CardRunner,
    key: { project: string; card: string; pr: number },
    worktree: string,
    round: number,
    earlier: Array<{ id: number }>,
    previousHead: string | null,
    found: Array<{ id: number; file?: string; line?: string }>,
  ): Promise<void> {
    const known = new Set(earlier.map((e) => e.id));
    const opened = found.filter((f) => !known.has(f.id));
    if (opened.length === 0) return;
    const first = earlier.length === 0;
    let touched: Map<string, Set<number>> | null = null;
    if (!first && previousHead) {
      const diff = await new Git(worktree).tryRun("diff", previousHead, "HEAD");
      touched = diff.ok ? touchedLines(diff.out) : null;
    }
    const code = (f: { file?: string; line?: string }): OpenedCode =>
      first ? "first" : openedCode(f, touched);
    recordOpened(
      this.d.db,
      key,
      round,
      this.clock(),
      opened.map((f) => ({ id: f.id, code: code(f) })),
    );
  }

  /**
   * File the findings a later review round may defer (boros#1279). One that repeats an open card (same file and claim)
   * becomes a comment on it; one that repeats an unfinished sweep item joins it; one the sweep rules take (the ledger
   * on and not full, a detail short enough) becomes a sweep item linked to the card. Any other (no literal file, too
   * big for the sweep, a filing that failed) is kept, and the round judges it as it would on a first review.
   */
  async deferFindings(
    this: CardRunner,
    project: Project,
    card: Card,
    round: number,
    findings: ReviewFinding[],
  ): Promise<{ deferred: DeferredFinding[]; kept: ReviewFinding[] }> {
    const deferred: DeferredFinding[] = [];
    const kept: ReviewFinding[] = [];
    if (findings.length === 0) return { deferred, kept };
    const settings = this.d.settings.get().sweep;
    const sweep = new SweepLedger(this.d.db, () => this.clock());
    const open = await this.d.backend.listCards(project).then(
      (cards) => cards.filter((c) => c.id !== card.id && c.status !== "done" && c.status !== "cancelled"),
      (e: unknown) => {
        this.d.notify(
          "heart.problem",
          `Could not list ${project.slug}'s cards to file ${card.id}'s deferred review findings`,
          errorText(e),
        );
        return null;
      },
    );
    // Without the open cards a repeat cannot be told: nothing is deferred.
    if (open === null) return { deferred, kept: findings };
    for (const finding of findings) {
      const path = plainPath(finding.file);
      if (!path) {
        kept.push(finding);
        continue;
      }
      const title = finding.summary.slice(0, 120);
      const note = `Also found by review round ${round} of ${card.id} (${classLabel(finding)}): ${finding.summary}`;
      const repeats = open.find(
        (c) => c.writeScope.includes(path) && normalisedClaim(c.title) === normalisedClaim(title),
      );
      if (repeats) {
        const commented = await this.d.backend
          .comment(project, repeats, `### ${note}`)
          .then(() => true)
          .catch((e: unknown) => {
            this.d.notify("heart.problem", `Could not comment on ${repeats.id}`, errorText(e));
            return false;
          });
        if (commented) deferred.push({ finding, filed: `joined ${repeats.id}` });
        else kept.push(finding);
        continue;
      }
      const item = sweep
        .unfinished(project.slug)
        .find((i) => i.path === path && normalisedClaim(i.title) === normalisedClaim(title));
      if (item) {
        sweep.alsoFound(project.slug, item.id, note);
        deferred.push({ finding, filed: `joined sweep item #${item.id}` });
        continue;
      }
      const followUp: Finding = {
        title,
        path,
        detail: [
          `Deferred by review round ${round} of ${card.id} (${classLabel(finding)})${finding.line !== undefined ? ` at line ${finding.line}` : ""}: ${finding.summary}`,
          finding.rule ? `Rule: ${finding.rule}` : "",
          finding.evidence ? `Evidence: ${finding.evidence}` : "",
        ]
          .filter(Boolean)
          .join("\n")
          .slice(0, 2_000),
        kind: "cleanup",
      };
      const routed = triageRule(followUp, "none", settings, sweep.open(project.slug).length);
      if (routed?.route !== "sweep") {
        kept.push(finding);
        continue;
      }
      try {
        const added = sweep.add(project.slug, card.id, followUp, {
          ...routed,
          reason: `a later review round of ${card.id} found it new and not essential (${classLabel(finding)})`,
        });
        deferred.push({ finding, filed: `filed as sweep item #${added.id}` });
      } catch (e) {
        this.d.notify(
          "heart.problem",
          `Could not record ${card.id}'s deferred review finding in the sweep ledger`,
          `${path}: ${errorText(e)}`,
        );
        kept.push(finding);
      }
    }
    return { deferred, kept };
  }

  /**
   * The verifier (brain/protocols/verify.md): a fresh session that checks each blocking finding against the code.
   * Null when it fails or its answer cannot be read: the caller then sends every finding on.
   */
  async verify(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    brief: string,
    diff: string,
    findings: ReviewFinding[],
  ): Promise<Verification | null> {
    let id: string | null = null;
    try {
      const session = this.d.sessions.start({
        project: project.slug,
        kind: "chew",
        role: "chew",
        risk,
        title: `Verify the review of ${card.id}`,
        cardId: card.id,
        cwd: worktree,
        level: "investigator",
        instructions: this.d.instructions.verify(brief, diff, verifierList(findings)),
        readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
        skillDirs: [],
        allowWebSearch: false,
      });
      id = session.id;
      this.tellRests(project);
      const turn = await this.d.sessions.send(
        session.id,
        "Verify the findings now. Finish with the boros-verification block.",
        "heart",
      );
      return turn.isError ? null : parseVerification(turn.text);
    } catch (e) {
      this.d.notify("heart.problem", `The review verifier of ${card.id} failed`, errorText(e));
      return null;
    } finally {
      if (id) this.d.sessions.end(id);
    }
  }
}

/**
 * A reader of the files committed at the worktree's HEAD (never the disk, so a symlink cannot lead outside the
 * repository): a file's text, null when the tree has no such file, undefined when git cannot read it.
 */
function committedFile(worktree: string): (file: string) => Promise<string | null | undefined> {
  const git = new Git(worktree);
  return async (file) => {
    const listed = await git.tryRun("ls-tree", "--name-only", "HEAD", "--", file);
    if (!listed.ok) return undefined;
    if (listed.out.trim() === "") return null;
    const blob = await git.tryRun("show", `HEAD:${file}`);
    return blob.ok ? blob.out : undefined;
  };
}
