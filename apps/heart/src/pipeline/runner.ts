import type { Card, Project } from "@boros/shared";
import { cardHistory } from "../attempts/history";
import { CardAttempts } from "../attempts/record";
import { EventLog } from "../events/log";
import { mixins } from "../heart/mixins";
import { type FangReport, findingText } from "../sessions/protocol";
import type { SweepService } from "../sweep/service";
import { CardPhases, type PhaseWho } from "../timeline/record";
import { RunnerCi } from "./ci-heal";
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
import { RunnerParking } from "./runner/parking";
import { RunnerQueueing } from "./runner/queueing";
import { ResumableSessions } from "./runner/resume";
import { RunnerReviewing } from "./runner/reviewing";
import { RunnerRun } from "./runner/run";
import { RunnerScope } from "./runner/scope";
import type {
  Outcome,
  Parked,
  PendingScope,
  PendingWrite,
  QuotaPause,
  ResearchContext,
  RunnerDeps,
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
    RunnerCiGate {}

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
  /** The phases of each attempt as events: fang, review, fix, CI, merge and quota pauses (HEART-165). */
  readonly phases: CardPhases;

  constructor(readonly d: RunnerDeps) {
    super();
    this.resumable = new ResumableSessions(d.db);
    this.checkpoints = new CardCheckpoints(d.db);
    this.ci = new CiRecord(d.db);
    this.attempts = new CardAttempts(d.db);
    this.phases = new CardPhases(
      d.db,
      d.events ?? new EventLog(d.db),
      // HEART-69's attempts, the ones the timeline groups its phases by.
      (project, card) => cardHistory(d.db, project, card).attempts.length,
      (e) =>
        d.notify(
          "heart.problem",
          "Could not record a card phase",
          e instanceof Error ? e.message : String(e),
        ),
    );
  }

  /** Who works in a phase: the session, and the runtime and model it runs on. */
  whoIs(session: string): PhaseWho {
    return {
      session,
      runtime: this.d.sessions.get(session)?.runtime ?? null,
      model: this.d.sessions.route(session)?.model ?? null,
    };
  }

  /** A card that waits for its approval again after a restart goes on with its attempt (HEART-145). */
  override resumeApproval(project: Project, card: Card): Promise<Outcome> {
    return this.recorded(project, card, () =>
      RunnerApproval.prototype.resumeApproval.call(this, project, card),
    );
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
    // The wait is a phase of its own: whatever phase the card is in (a merge) ends for it and resumes after.
    const resume = this.phases.pause(project.slug, card.id);
    return this.phases
      .track(project.slug, card.id, "ci", {}, () => this.watchCi(project, card, branch))
      .finally(resume);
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
