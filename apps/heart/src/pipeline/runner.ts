import type { Card, Project } from "@boros/shared";
import { mixins } from "../heart/mixins";
import { type FangReport, findingText } from "../sessions/protocol";
import { RunnerCi } from "./ci-heal";
import { CiRecord } from "./ci-record";
import type { BlockCause } from "./recovery";
import { RunnerApproval } from "./runner/approval";
import { RunnerBranches } from "./runner/branches";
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
import {
  CI_RUNS,
  NO_CHECKS_POLLS,
  type Parked,
  type PendingScope,
  type PendingWrite,
  type QuotaPause,
  type ResearchContext,
  type RunnerDeps,
} from "./runner/support";
import { RunnerTurns } from "./runner/turns";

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
    RunnerCi {}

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

  /** Every check run of the cards' pull requests, and the jobs and tests found flaky (HEART-29). */
  readonly ci: CiRecord;

  constructor(readonly d: RunnerDeps) {
    super();
    this.resumable = new ResumableSessions(d.db);
    this.ci = new CiRecord(d.db);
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
   * Wait for CI to finish (merges hold the lock meanwhile: they are one at a time anyway). CI cancelled, most
   * often because no runner picked the job, runs again up to CI_RUNS times in all: it says nothing about the code.
   */
  async waitForChecks(
    project: Project,
    card: Card,
    branch: string,
  ): Promise<"success" | "failure" | "cancelled" | "none"> {
    const deadline = Date.now() + (this.d.checksTimeoutMs ?? 60 * 60_000);
    const poll = this.d.checksPollMs ?? 20_000;
    let runs = 1;
    // Right after a push GitHub takes a few seconds to register the new commit's check runs: "none" then means "not
    // yet", not "this repository has no CI". Only a "none" that lasts NO_CHECKS_POLLS polls is believed.
    let none = 0;
    for (;;) {
      const state = await this.d.backend.checks(project, card, branch);
      if (state === "none" && ++none < NO_CHECKS_POLLS) {
        await new Promise((r) => setTimeout(r, poll));
        continue;
      }
      if (state === "cancelled" && runs < CI_RUNS) {
        runs++;
        await this.d.backend.rerunChecks(project, card, branch);
      } else if (state !== "pending") return state;
      if (Date.now() > deadline) return "failure";
      await new Promise((r) => setTimeout(r, poll));
    }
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
