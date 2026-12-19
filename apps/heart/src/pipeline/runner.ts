import type { Card, Project } from "@boros/shared";
import { cardHistory } from "../attempts/history";
import { CardAttempts } from "../attempts/record";
import { mixins } from "../heart/mixins";
import { type FangReport, findingText } from "../sessions/protocol";
import type { SweepService } from "../sweep/service";
import { CardPhases } from "../timeline/record";
import { type HealInput, type HealOutcome, RunnerCi } from "./ci-heal";
import { CiRecord } from "./ci-record";
import type { BlockCause } from "./recovery";
import { CardCheckpoints } from "./resume";
import { RunnerApproval } from "./runner/approval";
import { RunnerBranches } from "./runner/branches";
import { RunnerCiGate } from "./runner/ci-gate";
import { RunnerControl } from "./runner/control";
import { RunnerConversation } from "./runner/conversation";
import { RunnerDecisions } from "./runner/decisions";
import { RunnerFindings } from "./runner/findings";
import { forgetLoop, MERGE_LOOP, RunnerLoopGuard } from "./runner/loop-guard";
import { RunnerParking } from "./runner/parking";
import { RunnerQueueing } from "./runner/queueing";
import { ResumableSessions } from "./runner/resume";
import { RunnerReviewing } from "./runner/reviewing";
import { RunnerRun } from "./runner/run";
import { RunnerScope } from "./runner/scope";
import {
  errorText,
  type Outcome,
  type Parked,
  type PendingScope,
  type PendingWrite,
  type QuotaPause,
  type ResearchContext,
  type RunnerDeps,
} from "./runner/support";
import { RunnerTurns, type TurnGate } from "./runner/turns";

export type {
  Outcome,
  QuotaPauseMatch,
  RetryFrom,
  RunnerConnectivity,
  RunnerDeps,
} from "./runner/support";
export { chosenOption, cwdFolderName, findPullRequest, HELD_NOTE, OFFLINE_REASON } from "./runner/support";

/** Every method of the card runner, by subject. */
export interface RunnerMethods
  extends RunnerControl,
    RunnerRun,
    RunnerBranches,
    RunnerConversation,
    RunnerDecisions,
    RunnerScope,
    RunnerFindings,
    RunnerParking,
    RunnerApproval,
    RunnerQueueing,
    RunnerReviewing,
    RunnerTurns,
    RunnerCi,
    RunnerCiGate,
    RunnerLoopGuard {}

/**
 * Runs one card end to end: worktree → fang (implement) → scope check → PR → chew (review) → merge or
 * approval. Escalations pause the card and wait for the user's answer in the fang tab.
 *
 * Its methods live in `runner/`, one module per subject (HEART-106): add code to the subject's module, never here.
 * The few methods other modules reach through a `Pick<CardRunner, …>` stay here, since a mixin's method needs a
 * whole CardRunner as `this`.
 */
export class CardRunner extends mixins<RunnerMethods>(
  RunnerControl,
  RunnerRun,
  RunnerBranches,
  RunnerConversation,
  RunnerDecisions,
  RunnerScope,
  RunnerFindings,
  RunnerParking,
  RunnerApproval,
  RunnerQueueing,
  RunnerReviewing,
  RunnerTurns,
  RunnerCi,
  RunnerCiGate,
  RunnerLoopGuard,
) {
  replyWaiters = new Map<string, (text: string) => void>();
  approvals = new Map<string, () => void>();
  /** Cards the user dropped from an approval batch, back to Ready (project/card -> why). */
  drops = new Map<string, string>();
  /** Cards the user approved whose merge has not ended yet (project/card). */
  merging = new Set<string>();
  writes = new Map<string, PendingWrite>();
  /** Fang sessions that had to ask the user (not a first-pass card). */
  escalated = new Set<string>();
  /** Blocked reports the heart wrote itself (not the fang), with the cause each one stops the card for. */
  heartStops = new WeakMap<FangReport, BlockCause>();
  /** Cards running now (project/card): their latest version, their fang and, once cancelled, why. */
  active = new Map<
    string,
    {
      card: Card;
      fang: string | null;
      cancelled: string | null;
      research: ResearchContext | null;
      /** The token budget this run was extended to, once it passed the card's own. */
      extendedTo: number | null;
      /** Whether its fang is in a conversation, where a turn boundary may park it. */
      conversing: boolean;
      /** Cards a critical fix asked this one to yield its slot to, at its next turn boundary. */
      pauseFor: string[] | null;
    }
  >();
  /** Runs a kill switch aborted (project/card -> why): they end in Ready, keeping their branch and worktree (HEART-36). */
  aborts = new Map<string, string>();
  /** The question each waiting fang asked the user (session id -> question). */
  questions = new Map<string, string>();
  /** Fangs waiting for the user to widen their card's write scope (request id -> pending request). */
  scopes = new Map<string, PendingScope>();
  /** Cards paused until their runtime's quota resets (project/card -> what they wait on, wake them early). */
  pauses = new Map<string, QuotaPause>();
  /** Runs that ended held because boros went offline (project/card): their worktree and sessions stay. */
  heldRuns = new Set<string>();
  /** Cards parked until other cards end (project/card -> what they wait for). Their agent slots are free. */
  parked = new Map<string, Parked>();
  /** The fang and reviewer sessions of running cards, kept so the next run resumes them after a restart. */
  readonly resumable: ResumableSessions;
  /** Why the running card's run continues a restarted one (project/card -> reason), for its resumed reviewer. */
  restarts = new Map<string, string>();
  /**
   * Fang sessions resumed after a restart (session id -> how to start them fresh instead): used once, if the runtime
   * refuses the resume.
   */
  freshStarts = new Map<string, () => Promise<string>>();
  /** Fang sessions started fresh after a failed resume: if they fail too, every resume path failed (HEART-22). */
  freshened = new Set<string>();
  /** The checkpoints running cards leave when the heart's process ends on purpose (HEART-22). */
  readonly checkpoints: CardCheckpoints;
  /** Fang turns under way (session id -> the card's project/card and the turn), which a self-update waits for. */
  inTurn = new Map<string, { key: string; turn: Promise<unknown> }>();
  /** While a self-update is about to restart, no fang starts a new turn (HEART-118); null while turns may start. */
  turnGate: TurnGate | null = null;
  /** Fang sessions whose turn boros aborted for a restart: if it is called off, they are told and go on. */
  abortedForRestart = new Set<string>();

  /** Sweep cards' items (HEART-125): the heart sets it; null, no card is a sweep card. */
  sweeps: Pick<SweepService, "brief" | "settleReport" | "checklist"> | null = null;
  /** Running cards whose last CI wait ended because a CI incident holds them (project/card, FIX-97). */
  ciWaits = new Set<string>();
  /** Every check run of the cards' pull requests, and the jobs and tests found flaky (HEART-29). */
  readonly ci: CiRecord;
  /** One recorded row per card attempt (HEART-145). */
  readonly attempts: CardAttempts;
  /** The card timeline's runner phases, appended to the event log (HEART-165). */
  readonly phases: CardPhases;

  constructor(readonly d: RunnerDeps) {
    super();
    this.resumable = new ResumableSessions(d.db);
    this.checkpoints = new CardCheckpoints(d.db);
    this.ci = new CiRecord(d.db);
    this.attempts = new CardAttempts(d.db);
    this.phases = new CardPhases(
      d.db,
      d.events,
      (project, card) => cardHistory(d.db, project, card).attempts.length,
      (e) => d.notify("heart.problem", "Could not record a card phase", errorText(e)),
    );
  }

  /** A card that waits for its approval again after a restart goes on with its attempt (HEART-145). */
  override resumeApproval(project: Project, card: Card): Promise<Outcome> {
    return this.recorded(project, card, () =>
      RunnerApproval.prototype.resumeApproval.call(this, project, card),
    );
  }

  /**
   * One merge round (HEART-29), gated by the card's merge and CI loop (boros#1425): a round that starts on the same
   * commit and the same CI run as the one before waits its backoff first, and past `pipeline.loopLimit` rounds the
   * card blocks with cause no_progress_loop instead.
   */
  override async mergeHealing(m: HealInput): Promise<HealOutcome> {
    const state = {
      commit: await this.headOf(m.worktree),
      ci: this.latestCiRun(m.project, m.card),
      review: null,
    };
    const blocked = await this.loopGate(m.project, m.card, MERGE_LOOP, state);
    if (blocked !== null)
      return {
        kind: "ended",
        outcome: await this.stop(m.project, m.card, m.fang, m.worktree, blocked, "no_progress_loop"),
      };
    const healed = await RunnerCi.prototype.mergeHealing.call(this, m);
    if (healed.kind === "merged") forgetLoop(this.d.db, m.project.slug, m.card.id);
    return healed;
  }

  /** Wait for the user's approval of a high-risk merge; the card's run holds nothing else meanwhile. */
  awaitApproval(project: string, cardId: string): Promise<void> {
    return new Promise<void>((resolve) => this.approvals.set(`${project}/${cardId}`, resolve));
  }

  /** Whether a running card is only waiting for the user's approval to merge: a restart interrupts nothing of it. */
  awaitingApproval(project: string, cardId: string): boolean {
    return this.approvals.has(`${project}/${cardId}`);
  }

  /**
   * Wait for CI to finish (merges hold the lock meanwhile: they are one at a time anyway), judging a red CI by why it
   * is red (runner/ci-gate.ts, FIX-97).
   */
  waitForChecks(
    project: Project,
    card: Card,
    branch: string,
  ): Promise<"success" | "failure" | "cancelled" | "none"> {
    // A wait for CI is a phase of its own on the card's timeline (HEART-165).
    return this.inPhase(project, card, "ci", null, () => this.watchCi(project, card, branch));
  }

  /**
   * One review, for rescues, adoptions and lessons cards: every finding as text, whatever its severity. Card runs
   * weigh findings by severity and evidence instead (reviewRound).
   */
  async review(
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
  ): Promise<{ verdict: "approve" | "changes"; findings: string[] }> {
    const review = await this.chew(project, card, risk, worktree, base, brief);
    if (review.kind === "unread") return { verdict: "changes", findings: [review.text] };
    return { verdict: review.verdict.verdict, findings: review.verdict.findings.map(findingText) };
  }
}
