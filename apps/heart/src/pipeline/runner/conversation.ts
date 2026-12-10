import type { Card, EventName, Project } from "@boros/shared";
import type { QuotaWindow } from "../../feast/usage";
import { LOOP_CAP } from "../../feast/wakeups";
import { Git } from "../../git";
import { type RelatedCard, relatedCardIds, relatedCardsBrief } from "../../project/brief";
import { type FangReport, parseFangReport } from "../../sessions/protocol";
import type { BlockCause } from "../recovery";
import { RESTART_CALLED_OFF } from "../resume";
import type { CardRunner } from "../runner";
import { switchedNote } from "./failover";
import { blockedNote, onlyTheUser, questionText, withFacts } from "./support";

/** The fang's conversation: its turns, facts and token budget. */
export class RunnerConversation {
  /**
   * Fetch the default branch for the card's agents, whose sandbox cannot, and tell them where the cards their card
   * names stand: status from the backend, merged or not from the default branch (squash merges leave the branch's
   * own commits off it). Empty when the card names no other card.
   */
  async relatedFacts(this: CardRunner, project: Project, card: Card, worktree: string): Promise<string> {
    const git = new Git(worktree);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (hasRemote) await git.tryRun("fetch", "--prune", "origin");
    const ids = relatedCardIds(card);
    if (ids.length === 0) return "";
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
    const cards = await this.d.backend.listCards(project).catch(() => [] as Card[]);
    const related: RelatedCard[] = [];
    for (const id of ids) {
      const known = cards.find((c) => c.id === id);
      const log = await git.tryRun("log", base, "-F", `--grep=(${id}):`, "--format=%h", "-n", "1");
      related.push({
        id,
        title: known?.title,
        status: known?.status,
        mergedAs: log.ok && log.out ? log.out : null,
      });
    }
    return relatedCardsBrief(related, base);
  }

  /** One fang turn, handling escalations (needs decision / research) and the token budget until done or blocked. */
  async converse(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prompt: string,
  ): Promise<FangReport | null> {
    const entry = this.active.get(`${project.slug}/${card.id}`);
    if (entry) entry.conversing = true;
    try {
      return await this.conversation(project, card, sessionId, worktree, prompt);
    } finally {
      if (entry) {
        entry.conversing = false;
        entry.pauseFor = null;
      }
    }
  }

  async conversation(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prompt: string,
  ): Promise<FangReport | null> {
    const s = this.d.settings.get();
    let message = prompt;
    let alerted = false;
    let failures = 0;
    let invalidWrites = 0;
    /** Set while the card is paused for quota: the window it waits on, and since when. */
    let paused: { window: QuotaWindow; since: Date } | null = null;
    for (;;) {
      // A turn boundary: a critical fix that blocks every card may have asked this one to yield its slot.
      const yieldTo = this.takePause(project, card);
      if (yieldTo) {
        const why = `it yielded its slot to ${yieldTo.join(", ")}, a fix for a bug that blocks every card`;
        const blocked = await this.park(project, card, sessionId, worktree, yieldTo, why);
        if (!blocked) return null;
        message = `${await this.catchUp(worktree, yieldTo)}${blockedNote(blocked)} Then go on with this:\n\n${message}`;
      }
      await this.untilRestart();
      // A lost session takes no message: stop here, whether it was lost in a turn or between two (FIX-85).
      if (this.d.sessions.isLost(sessionId)) {
        this.freshStarts.delete(sessionId);
        return this.heartStop("crash", {
          status: "blocked",
          summary:
            "The fang's session was lost: the session supervisor that ran it stopped. The work it left in the worktree is kept on the card's branch.",
          decisions: [],
          lessons: [],
          findings: [],
        });
      }
      const sentAt = this.clock().getTime();
      const turn = await this.watchedTurn(project, card, sessionId, message);
      // The heart's process is about to end: what the turn left is checkpointed, and nothing more is sent.
      const waited = await this.untilRestart();
      if (this.cancelledWhy(project, card)) return null;
      // The restart was called off after this turn was aborted for it: the fang continues in the same session.
      if (waited && turn !== "stalled" && (turn.isError || !parseFangReport(turn.text))) {
        message = RESTART_CALLED_OFF;
        continue;
      }
      if (turn === "stalled") {
        this.freshStarts.delete(sessionId);
        const minutes = this.d.settings.get().cards.stallMinutes;
        return this.heartStop("stalled", {
          status: "blocked",
          summary: `The fang made no progress for ${minutes} minutes, even after a nudge: its work is checkpointed on its branch and its slot freed.`,
          decisions: [],
          lessons: [],
          findings: [],
        });
      }
      // The runtime refused to resume the fang after a restart: the same session starts again, fresh.
      const fresh = turn.resumeRefused ? this.freshStarts.get(sessionId) : undefined;
      this.freshStarts.delete(sessionId);
      if (fresh) {
        message = await fresh();
        continue;
      }
      // An AI that could not do the work at all (quota, login, unreachable, overflowing context) rests, and the card
      // goes on with the next eligible AI of the list (ADR 0031). With none awake, a quota refusal waits as before.
      if (turn.isError && turn.unavailable) {
        const switched = await this.failOver(project, card, sessionId, turn.unavailable);
        if (switched) {
          message = `${switchedNote(switched)} Then go on with this:\n\n${message}`;
          continue;
        }
      }
      // A refusal for quota is not a failure of the agent: wait for the window to reset (or the next retry), then
      // send the same message. A refused retry costs no quota and just keeps the pause.
      if (turn.isError && turn.quota) {
        const first = paused === null;
        paused ??= { window: turn.quota.window === "weekly" ? "weekly" : "session", since: this.clock() };
        const waited = await this.waitForQuota(project, card, sessionId, worktree, turn.quota, {
          first,
          turnMs: this.clock().getTime() - sentAt,
          tokens: turn.tokens,
        });
        if (waited === "cancelled") return null;
        if (waited === "loop") {
          this.freshStarts.delete(sessionId);
          return this.heartStop("quota_loop", {
            status: "blocked",
            summary: `The runtime refused the card for quota again within a minute of each of its last ${LOOP_CAP} resumes: its work is kept on its branch.`,
            decisions: [],
            lessons: [],
            findings: [],
          });
        }
        continue;
      }
      // A turn that failed because boros is offline is no failure of the agent: hold the card, then send it again.
      if (turn.isError && !turn.quota && this.d.connectivity) {
        if ((await this.d.connectivity.failed(turn.text)) === "offline") {
          if (!(await this.waitOnline(project, card, sessionId))) return null;
          continue;
        }
      }
      // A fresh session that replaced an interrupted one failed too: every way to resume the card failed.
      if (turn.isError && this.freshened.has(sessionId)) {
        this.freshened.delete(sessionId);
        const report = this.heartStop("crash", {
          status: "blocked",
          summary: `boros could not resume this card after a restart: its session could not be resumed and a fresh session in its worktree failed too (${turn.text.slice(-300) || "no output"}). Its branch is kept.`,
          decisions: [],
          lessons: [],
          findings: [],
        });
        this.resumeFailed.set(report, "every resume path failed after a restart");
        return report;
      }
      if (!turn.isError) this.freshened.delete(sessionId);
      // A turn accepted again ends the card's quota episode, also one a restart carried over.
      if (!turn.isError) this.d.wakeups?.clear(project.slug, card.id);
      if (paused && !turn.isError) {
        this.quotaBack(project, sessionId, paused);
        paused = null;
      }
      // The head may have changed the card (budget, criteria) while the turn ran.
      card = this.current(project, card);
      if (turn.tokens >= card.tokenBudget * s.cards.budgetAlert && !alerted) {
        alerted = true;
        this.d.notify(
          "card.budget_alert",
          `${card.id} used ${Math.round((turn.tokens / card.tokenBudget) * 100)}% of its budget`,
          card.title,
          `/p/${project.slug}`,
        );
      }
      const report = parseFangReport(turn.text);
      // A finished or blocked card ends here even past its budget: the work is done, there is nothing to pay for.
      if (report && (report.status === "done" || report.status === "blocked")) return report;
      // An overrun never replaces what the fang says: the budget grows once by itself and the turn is handled as
      // any other. Past the extended budget the card stops, except for a question only the user may answer, which
      // costs nothing while it waits.
      if (turn.tokens >= this.budgetOf(project, card) && !this.extendBudget(project, card, sessionId, turn)) {
        if (!onlyTheUser(report)) return await this.overrun(project, card, sessionId, turn.tokens, report);
      }
      if (!report) {
        if (turn.isError && ++failures >= s.quality.cardFailureLimit) {
          return this.heartStop("crash", {
            status: "blocked",
            summary: `The agent failed ${failures} times: ${turn.text.slice(-500)}`,
            decisions: [],
            lessons: [],
            findings: [],
          });
        }
        message = "Finish with the boros-report block as described in your instructions.";
        continue;
      }
      // A bug found mid-run is filed at once; one that blocks this card parks it until the fix ends.
      if (report.status === "report_bug") {
        const next = await this.reportBug(project, card, sessionId, worktree, report);
        if (next === null) return null;
        message = next;
        continue;
      }
      let asked: { question: string; context: string } | null = null;
      if (report.status === "write_request") {
        const step = await this.handleWrite(project, card, sessionId, worktree, report);
        if (step.next === "cancel") return null;
        if (step.next === "resume") {
          invalidWrites = step.invalid ? invalidWrites + 1 : 0;
          if (invalidWrites >= s.quality.cardFailureLimit) {
            return {
              status: "blocked",
              summary: `The agent sent ${invalidWrites} invalid write requests. ${step.message}`,
              decisions: [],
              lessons: [],
              findings: [],
            };
          }
          message = step.message;
          continue;
        }
        asked = step;
      }

      // A wider write scope: granted at once inside the repository, judged otherwise, never from a chat answer.
      if (report.status === "needs_decision" && (report.scope ?? []).length > 0) {
        const next = await this.widen(project, card, sessionId, report);
        if (next === null) return null;
        if (next) {
          card = next.card;
          message = next.message;
          continue;
        }
      }

      // A question that is not a scope request nor a one-way door's last step is researched, not asked (ADR 0025).
      if (
        !asked &&
        (report.status === "needs_decision" || report.status === "research_request") &&
        !report.irreversible &&
        (report.scope ?? []).length === 0
      ) {
        const answered = await this.decide(project, card, sessionId, worktree, report);
        if (this.cancelledWhy(project, card)) return null;
        if (answered !== null) {
          message = withFacts(answered, await this.relatedFacts(project, card, worktree));
          continue;
        }
      }

      // Escalation: pause this card and wait for the user (decision 24).
      this.escalated.add(sessionId);
      const question = asked?.question ?? questionText(report);
      const event: EventName =
        report.status === "research_request" ? "card.research_request" : "card.needs_decision";
      await this.d.setCardStatus(project, card, "needs_decision");
      this.d.sessions.setState(sessionId, "waiting_user");
      this.d.notify(event, `${card.id} needs you`, question, `/p/${project.slug}/fang/${card.id}`);
      this.questions.set(sessionId, question);
      const reply = await new Promise<string>((resolve) => this.replyWaiters.set(sessionId, resolve));
      this.questions.delete(sessionId);
      if (/^cancel\b/i.test(reply.trim()) || this.cancelledWhy(project, card)) return null;
      await this.d.setCardStatus(project, card, "in_progress");
      card = this.current(project, card);
      message = withFacts(
        `${asked ? `${asked.context} ` : ""}The user answered: ${reply}`,
        await this.relatedFacts(project, card, worktree),
      );
    }
  }

  /**
   * Wait for the user's answer to a question the fang asked before a restart (ADR 0031): the card stays in
   * needs_decision, and the answer resumes the same session. Null when the card was cancelled meanwhile.
   */
  async awaitAnswer(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    question: string,
  ): Promise<string | null> {
    this.escalated.add(sessionId);
    this.d.sessions.setState(sessionId, "waiting_user");
    this.questions.set(sessionId, question);
    const reply = await new Promise<string>((resolve) => this.replyWaiters.set(sessionId, resolve));
    this.questions.delete(sessionId);
    if (/^cancel\b/i.test(reply.trim()) || this.cancelledWhy(project, card)) return null;
    await this.d.setCardStatus(project, card, "in_progress");
    return reply;
  }

  /** The tokens this run may use: the card's budget, or what it was extended to if that is more. */
  budgetOf(this: CardRunner, project: Project, card: Card): number {
    return Math.max(card.tokenBudget, this.active.get(`${project.slug}/${card.id}`)?.extendedTo ?? 0);
  }

  /**
   * Give a run that passed its budget another one, counted from what it has used, without asking anyone. Returns
   * false when the run already had its extension.
   */
  extendBudget(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    turn: { tokens: number },
  ): boolean {
    const entry = this.active.get(`${project.slug}/${card.id}`);
    if (!entry || entry.extendedTo !== null) return false;
    entry.extendedTo = turn.tokens + card.tokenBudget;
    const detail = `${card.id} used ${turn.tokens} tokens, past its budget: extended once, from ${card.tokenBudget} to ${entry.extendedTo} tokens. Another overrun blocks the card.`;
    this.d.tell(project.slug, sessionId, detail);
    this.d.budgetExtended?.(project, card, detail);
    return true;
  }

  /**
   * The second overrun: the report that blocks the card, with the cause and whatever the fang was asking, so the
   * retry knows both. A write scope the heart grants by itself is granted first: it costs nothing and the retry
   * starts with it.
   */
  async overrun(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    tokens: number,
    report: FangReport | null,
  ): Promise<FangReport> {
    if (report?.status === "needs_decision" && (report.scope ?? []).length > 0)
      await this.widen(project, card, sessionId, report, true);
    const cause = `Token budget exhausted twice (${tokens} tokens used, ${this.budgetOf(project, card)} allowed after its one extension).`;
    const last = !report
      ? ""
      : report.status === "write_request"
        ? `\n\nThe fang's write_request was not processed: ${report.summary}`
        : `\n\nThe fang was asking:\n${questionText(report)}`;
    return this.heartStop("budget_exhausted", {
      status: "blocked",
      summary: `${cause}${last}`,
      decisions: [],
      lessons: [],
      findings: report?.findings ?? [],
    });
  }

  /** Mark a blocked report the heart wrote itself with its own cause: it is not the fang reporting blocked. */
  heartStop(this: CardRunner, cause: BlockCause, report: FangReport): FangReport {
    this.heartStops.set(report, cause);
    return report;
  }

  /**
   * Why a run that ended without done stops (ADR 0040): the cause of a stop the heart made itself (repeated agent
   * failures are a crash, a second budget overrun is budget_exhausted), otherwise the fang's own blocked report.
   */
  blockCause(this: CardRunner, report: FangReport): BlockCause {
    return this.heartStops.get(report) ?? "fang_blocked";
  }
}
