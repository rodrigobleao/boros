import type { Card, Project, QuestionGroup, RuntimeId, SessionInfo } from "@boros/shared";
import type { QuotaWindow } from "../feast/usage";
import type { Heart } from "../heart";
import type { PauseMatch, QuotaPause } from "../interviews/queue";
import type { JudgeQuestion } from "../judge/judge";
import { projectContext } from "../project/context";
import type { JudgeAnswer } from "../sessions/protocol";
import { AUTONOMOUS_ROUNDS, type JudgeWait } from "./support";

/** The reason of the research verdict the judge returns for a question it did not answer (judge/judge.ts). */
const NO_VERDICT = "The judge gave no verdict.";

/** Set once the interviews the earlier heart left open after their conclusion were closed (FIX-51). */
const CLOSE_CONCLUDED_ONCE = "interviews.close-concluded.once";

/** What a card says about its interview's chat, which stays readable in History. */
const chatLink = (project: string, sessionId: string) =>
  `The interview's chat is archived in boros: \`/p/${project}/chat/${sessionId}\``;

/** Head turns and interviews: lick all, quota pauses and the judge answering for the user. */
export class HeartInterviews {
  /**
   * After a restart lick all continues (ADR 0030): interviews whose chat is gone end, autonomous ones are told to go
   * on where they stopped (nobody else would write to them), and free slots open the next cards. The continue turns
   * run in the background: this resolves without waiting for any agent.
   */
  async resumeInterviews(this: Heart): Promise<void> {
    this.closeConcludedInterviews();
    const open = (sessionId: string) => {
      const chat = this.sessions.chats.get(sessionId);
      return chat !== undefined && !chat.info.archivedAt;
    };
    for (const { sessionId } of this.interviews.recover(open)) {
      if (this.sessions.chatMode(sessionId) !== "autonomous" || this.unpausing.has(sessionId)) continue;
      this.inBackground(this.continueInterview(sessionId), `resuming the interview in chat ${sessionId}`);
    }
    await this.interviews.pumpAll();
  }

  /**
   * A card's interview is over: its chat's session ends, the chat is archived and the card leaves lick all, which
   * frees its slot. Returns the archived chat, or null when the card had none open.
   */
  closeInterview(this: Heart, project: string, cardId: string): string | null {
    const chat = this.sessions.chats.forCard(project, cardId);
    if (chat) this.archiveChat(chat.sessionId);
    this.interviews.concluded(project, cardId);
    return chat?.sessionId ?? null;
  }

  /** Close the interview of a card that left the backlog, and link its chat from the card. */
  endInterview(this: Heart, projectSlug: string, cardId: string): void {
    const sessionId = this.closeInterview(projectSlug, cardId);
    if (!sessionId) return;
    // Deferred: cacheCard calls this from inside database transactions.
    const link = Promise.resolve().then(async () => {
      const project = this.projects.get(projectSlug);
      const card = this.cachedCard(projectSlug, cardId);
      if (!card) return;
      await this.backend.comment(
        project,
        card,
        `### boros ended this card's interview\n\n${chatLink(projectSlug, sessionId)}`,
      );
    });
    this.inBackground(link, `linking ${cardId}'s interview chat from the card`);
  }

  /** An interview decided against promoting: the card records why, the digest lists it and the interview ends. */
  async keepCard(this: Heart, project: Project, card: Card, reason: string): Promise<void> {
    const chat = this.sessions.chats.forCard(project.slug, card.id);
    const link = chat ? `\n\n${chatLink(project.slug, chat.sessionId)}` : "";
    await this.backend.comment(
      project,
      card,
      `### boros kept this card in the ${card.backlog ?? "near-term"} backlog\n\n${reason}${link}`,
    );
    this.digest.recordKept(project.slug, card, reason);
    this.closeInterview(project.slug, card.id);
    this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
  }

  /**
   * Once, on the first boot with FIX-51: close the interviews left open although they concluded. An interview is a
   * card chat that was sent `lick <ID>`; it concluded when its card is no longer in the backlog.
   */
  closeConcludedInterviews(this: Heart): void {
    if (this.d.db.kvGet(CLOSE_CONCLUDED_ONCE)) return;
    for (const project of this.projects.list()) {
      for (const { sessionId, info } of this.sessions.chats.open(project.slug)) {
        if (info.kind !== "card" || !info.cardId) continue;
        const card = this.cachedCard(project.slug, info.cardId);
        if (!card || card.status === "backlog") continue;
        const lick = new RegExp(`^lick\\s+${card.id}\\b`, "i");
        if (!this.sessions.messages(sessionId).some((m) => m.role === "user" && lick.test(m.text))) continue;
        this.endInterview(project.slug, card.id);
      }
    }
    this.d.db.kvSet(CLOSE_CONCLUDED_ONCE, this.now().toISOString());
  }

  /** Tell an interview's head that boros restarted, and handle its answer like any head turn. */
  async continueInterview(this: Heart, sessionId: string): Promise<void> {
    const info = this.reviveChat(sessionId);
    await this.headTurn(
      info,
      "boros restarted during this interview: continue it where it stopped.",
      "heart",
    );
  }

  /** A head turn nobody awaits; `idle()` does. */
  inBackground(this: Heart, work: Promise<void>, where: string): void {
    const run: Promise<void> = work
      .catch((e: unknown) => this.problem(e, where))
      .finally(() => this.continuing.delete(run));
    this.continuing.add(run);
  }

  /**
   * Send a head its message and act on what it answers. A lick all interview refused for quota is paused instead:
   * the refusal answers nothing, and the heart sends the message again by itself (principle 5). `resuming` is the
   * pause whose message this turn sends again.
   */
  async headTurn(
    this: Heart,
    info: SessionInfo,
    text: string,
    from: "user" | "heart",
    opts: { round?: number; resuming?: QuotaPause; reporting?: boolean; message?: string } = {},
  ): Promise<void> {
    // An update that ends Head sessions holds new Head turns (boros#1717): the message is stored for after the
    // restart. A quota pause's retry stays paused and is sent again later; a message taken up again is never held.
    if (this.headTurnsHeld() && opts.message === undefined) {
      if (!opts.resuming) this.storeHeadMessage(info, text, from);
      return;
    }
    // The user's message is recorded before its turn, so a restart that cuts the turn never loses it (ADR 0118).
    const message =
      opts.message ?? (from === "user" ? this.recordHeadMessage(info, text, "user", "running") : undefined);
    this.headTurnStarted(message);
    // How the message ended: answered, failed with why, or left for the restart to take up again (null).
    let outcome: { state: "answered" | "failed"; reason?: string } | null = null;
    try {
      outcome = await this.sendHeadTurn(info, text, from, opts);
    } catch (e) {
      // Cut by the update or restart under way: the restart takes it up again.
      if (!this.headTurnsHeld() && !this.updater.isRestarting())
        outcome = { state: "failed", reason: e instanceof Error ? e.message : String(e) };
      throw e;
    } finally {
      this.headTurnEnded(message);
      if (message !== undefined && outcome !== null)
        this.moveHeadMessage(message, outcome.state, outcome.reason);
    }
  }

  /** The turn of headTurn, once it may start: how its message ended, or null when a restart is to take it up. */
  async sendHeadTurn(
    this: Heart,
    info: SessionInfo,
    text: string,
    from: "user" | "heart",
    opts: { round?: number; resuming?: QuotaPause; reporting?: boolean },
  ): Promise<{ state: "answered" | "failed"; reason?: string } | null> {
    this.headTurns.set(info.id, (this.headTurns.get(info.id) ?? 0) + 1);
    const interview = this.interviews.unpause(info.id);
    // A head chat's waiting message ends its pause only when it is answered (FIX-242): any other turn, the heart's
    // or the user's, leaves it waiting, and the heart sends it once this turn is over.
    const waiting = interview || opts.resuming ? null : this.headPause(info.id);
    const holding = waiting !== null && !this.unpausing.has(info.id);
    if (holding) this.unpausing.add(info.id);
    let accepted = false;
    try {
      const paused = interview ?? opts.resuming ?? waiting;
      const message = opts.resuming?.message ?? text;
      const sent = { from, resuming: opts.resuming !== undefined };
      const refreshing = this.syncHeadCheckout(info);
      if (refreshing) await refreshing;
      const turn = await this.sessions.send(info.id, text, from, this.headFacts(info));
      if (turn.escalated) {
        // The supervision gave the interview's attempt up (HEART-123): its text is boros's, not the head's.
        this.interviewEscalated(info.project, info.id, turn.escalated.reason);
        return { state: "answered", reason: "escalated" };
      }
      // A quota pause takes the message over: its own stored retry sends it again (boros#797).
      const handedOver = { state: "failed", reason: "paused for quota: the pause sends it again" } as const;
      if (turn.quota) {
        const refusal = { runtime: info.runtime, ...turn.quota };
        if (this.pauseInterview(info.project, info.id, refusal, message, paused)) return handedOver;
        if (this.pauseHead(info, refusal, message, paused, sent)) return handedOver;
      }
      if (paused) {
        // A try that failed for another reason answered nothing either: it stays paused until the next one.
        if (turn.isError) {
          const refusal = { runtime: info.runtime, window: paused.window, resetsAt: null };
          if (this.pauseInterview(info.project, info.id, refusal, message, paused)) return handedOver;
          if (opts.resuming && this.pauseHead(info, refusal, message, paused, sent)) return handedOver;
        } else {
          if (opts.resuming) this.answeredHead(info.id, opts.resuming);
          // The runtime that took this turn has room again, and only that one: when the paused runtime refused
          // again and another AI of the chain answered (boros#1285), the chat is on that AI now, and the answer
          // says nothing about the runtime that refused, nor does that refusal's window name one of this AI's.
          const answeredOn = this.sessions.get(info.id)?.runtime ?? info.runtime;
          const window = answeredOn === paused.runtime ? paused.window : null;
          this.quotaRestored(answeredOn, window, new Date(paused.since));
        }
      }
      accepted = !turn.isError;
      // A turn that failed while an update ends the Head sessions (or the heart restarts) was cut by it: the
      // restart takes its message up again (boros#1717).
      if (turn.isError && (this.headTurnsHeld() || this.updater.isRestarting())) return null;
      await this.handleHeadOutput(info.project, turn.text, info.id, opts.round, opts.reporting);
      return turn.isError ? { state: "failed", reason: "the turn failed" } : { state: "answered" };
    } finally {
      if (holding) {
        this.unpausing.delete(info.id);
        // The runtime took this turn, so it has room again: the waiting message goes now, not at the next try.
        if (accepted) this.wakeHead(info.id);
      }
    }
  }

  /**
   * Pause an interview until its window resets, or until the next try (`feast.quotaRetryMinutes`) in case the
   * provider reset it early, whichever comes first. Only the first pause of a refusal is told in the chat. False when
   * the chat is not an interview of lick all.
   */
  pauseInterview(
    this: Heart,
    project: string | null,
    sessionId: string,
    refusal: { runtime: string; window: QuotaWindow; resetsAt: string | null },
    message: string,
    previous?: QuotaPause | null,
  ): boolean {
    const now = this.now().getTime();
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const resets = refusal.resetsAt ? Date.parse(refusal.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - now) + (this.d.quotaMarginMs ?? 60_000)
      : minutes * 60_000;
    const retryAt = new Date(now + Math.min(untilReset, minutes * 60_000)).toISOString();
    const paused = this.interviews.pause(sessionId, {
      runtime: refusal.runtime,
      window: refusal.window,
      retryAt,
      since: previous?.since ?? new Date(now).toISOString(),
      message,
    });
    if (paused && !previous) {
      const at = new Date(now + untilReset).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      });
      this.sessionMessage(
        project,
        sessionId,
        `Paused: the runtime's ${refusal.window} quota is used up. The interview continues by itself at ${at}; boros tries again every ${minutes} minutes in case it resets early.`,
      );
    }
    return paused;
  }

  /** Send every interview whose quota pause is due its message again, in the background. */
  continuePausedInterviews(this: Heart): void {
    const now = this.now().getTime();
    for (const { project: _project, card, sessionId, ...pause } of this.interviews.pausedByQuota()) {
      if (Date.parse(pause.retryAt) > now || this.unpausing.has(sessionId)) continue;
      this.unpausing.add(sessionId);
      const send = async () => {
        try {
          await this.headTurn(
            this.reviveChat(sessionId),
            `The runtime's quota stopped your last turn: continue it where it stopped. The message you were answering:\n\n${pause.message}`,
            "heart",
            { resuming: pause },
          );
        } catch (e) {
          // Tried again later, not on every tick.
          const retry = this.d.settings.get().feast.quotaRetryMinutes * 60_000;
          this.interviews.pause(sessionId, { ...pause, retryAt: new Date(now + retry).toISOString() });
          throw e;
        } finally {
          this.unpausing.delete(sessionId);
        }
      };
      this.inBackground(send(), `continuing ${card}'s interview after a quota pause`);
    }
  }

  /**
   * An autonomous head chat asked questions: the judge answers each one (directly or through a research session),
   * each answer becomes a provisional link, and the answers go to the head as the user's reply would. Only an
   * irreducible question waits for the user.
   */
  async answerForUser(
    this: Heart,
    projectSlug: string,
    headId: string,
    groups: QuestionGroup[],
    round: number,
  ): Promise<void> {
    const asked = groups.flatMap((g) => g.questions);
    if (round >= AUTONOMOUS_ROUNDS) {
      this.notify(
        "head.question",
        "Questions wait for you",
        `The judge answered ${round} rounds in a row; this one is yours.`,
        `/p/${projectSlug}`,
      );
      this.sessionMessage(
        projectSlug,
        headId,
        `The judge answered ${round} rounds of questions in a row, so this round waits for you.`,
      );
      this.interviews.waiting(headId);
      return;
    }
    const project = this.projects.get(projectSlug);
    const questions: JudgeQuestion[] = asked.map((q) => ({
      id: q.id,
      text: q.text,
      options: q.options.map((o) => o.label),
      recommended: q.options[q.recommended]?.label,
    }));
    this.sessionMessage(projectSlug, headId, `The judge answers ${questions.length} question(s) for you.`);
    const verdicts = await this.judgeHead(project, headId, questions);
    if (!verdicts) return;
    const answers: string[] = [];
    const links: string[] = [];
    const waiting: string[] = [];
    for (const [i, q] of questions.entries()) {
      const verdict = verdicts[i];
      if (!verdict || verdict.verdict === "user") {
        // One question with its options and the head's recommendation, so the user answers it in one reply.
        const options = q.options.length > 0 ? `; options: ${q.options.join(" / ")}` : "";
        const recommended = q.recommended ? `; recommended: ${q.recommended}` : "";
        waiting.push(`${q.text} (${verdict?.why || "only you can answer it"}${options}${recommended})`);
        continue;
      }
      try {
        const decision =
          verdict.verdict === "research"
            ? (await this.researchInterview(project, q)).decision
            : await this.decisions.recordJudged(
                project,
                null,
                q,
                verdict.verdict === "decide"
                  ? verdict
                  : {
                      id: q.id,
                      verdict: "decide",
                      choice: q.recommended ?? q.options[0] ?? "the head's recommendation",
                      rationale: `The head's recommendation; the judge refused another answer: ${verdict.why}`,
                      confidence: "low",
                      reversalCost: "medium",
                      door: "two-way",
                    },
              );
        answers.push(`${q.text}: ${decision.choice}`);
        links.push(`${decision.id}: ${decision.choice}`);
      } catch (e) {
        waiting.push(`${q.text} (the judge's answer failed: ${e instanceof Error ? e.message : String(e)})`);
      }
    }
    // A near-term card's pull became an interview; what only the user answers parks it (boros#1558).
    this.pullAsked(projectSlug, headId, waiting.length > 0 ? waiting.join("; ").slice(0, 300) : null);
    if (links.length > 0)
      this.sessionMessage(
        projectSlug,
        headId,
        `The judge answered for you, provisionally (accept or swap with \`boros decisions\`):\n${links.map((l) => `- ${l}`).join("\n")}`,
      );
    if (waiting.length > 0) {
      this.notify(
        "head.question",
        "Only you can answer",
        waiting.join("; ").slice(0, 200),
        `/p/${projectSlug}`,
      );
      this.sessionMessage(
        projectSlug,
        headId,
        `Waiting for your answer:\n${waiting.map((w) => `- ${w}`).join("\n")}`,
      );
      // A lick all interview frees its slot: its chat stays open for the user (ADR 0030).
      this.interviews.waiting(headId);
    }
    if (answers.length === 0) return;
    const reply =
      waiting.length > 0
        ? `${answers.join("\n")}\n\nThe user answers the other question(s) themselves.`
        : answers.join("\n");
    const info = this.sessions.get(headId);
    if (!info || info.state === "ended") return;
    await this.headTurn(info, reply, "heart", { round: round + 1 });
  }

  /**
   * The judge's verdicts on a head chat's questions. A judge refused for quota gives none: researching or asking the
   * user instead would answer nothing (principle 5). A lick all interview is paused; any other chat waits here and
   * asks the judge again. Null when these verdicts are no longer wanted from this call.
   */
  async judgeHead(
    this: Heart,
    project: Project,
    headId: string,
    questions: JudgeQuestion[],
  ): Promise<JudgeAnswer[] | null> {
    const turns = this.headTurns.get(headId);
    // The refusal the questions wait on: the last one, with the runtime that gave it.
    let paused: { runtime: RuntimeId; window: QuotaWindow; since: Date } | null = null;
    let since: Date | null = null;
    const judges = () =>
      this.sessions.list(project.slug).filter((s) => s.kind === "judge" && s.cardId === null);
    for (;;) {
      const mark = this.usage.refusalMark();
      // The judge opens a newly routed session for each attempt, before it first waits: the one that appears
      // during the call itself is this attempt's, whatever other interviews ask their judges meanwhile.
      const before = new Set(judges().map((s) => s.id));
      const asking = this.judge.judge({ project, card: null, risk: null, questions });
      const [mine] = judges().filter((s) => !before.has(s.id));
      const verdicts = await asking;
      const unanswered = verdicts.some((v) => v.verdict === "research" && v.why === NO_VERDICT);
      if (!unanswered) {
        // The runtime that gave this verdict has room again, and only that one: a verdict from another runtime the
        // routing chose meanwhile says nothing about the runtime that refused, nor is that refusal's window its own.
        const runtime = mine ? (this.sessions.get(mine.id)?.runtime ?? mine.runtime) : null;
        if (paused && runtime)
          this.quotaRestored(runtime, runtime === paused.runtime ? paused.window : null, paused.since);
        return verdicts;
      }
      const refused = this.usage.refusalSince(mark);
      if (!refused) return verdicts;
      const again =
        "The quota stopped the judge before your questions were answered: ask them again in a boros-questions block.";
      if (this.pauseInterview(project.slug, headId, refused, again)) return null;
      await this.waitForJudgeQuota(project.slug, headId, refused, paused === null);
      since ??= this.now();
      paused = { runtime: refused.runtime, window: refused.window, since };
      const chat = this.sessions.chats.get(headId);
      if (!chat || chat.info.archivedAt || this.headTurns.get(headId) !== turns) return null;
      if (this.sessions.chatMode(headId) !== "autonomous") {
        this.sessionMessage(project.slug, headId, "The questions above wait for your answers.");
        return null;
      }
    }
  }

  /**
   * Wait until the window resets, or until the next try (`feast.quotaRetryMinutes`) in case the provider reset it
   * early, whichever comes first. Only the first pause of a refusal is told in the chat, and never in the Boros Head
   * chat.
   */
  async waitForJudgeQuota(
    this: Heart,
    project: string,
    headId: string,
    refusal: { runtime: string; window: QuotaWindow; resetsAt: string | null },
    first: boolean,
  ): Promise<void> {
    const now = this.now().getTime();
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const resets = refusal.resetsAt ? Date.parse(refusal.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - now) + (this.d.quotaMarginMs ?? 60_000)
      : minutes * 60_000;
    let wait: JudgeWait | undefined;
    const woken = new Promise<void>((resolve) => {
      // Unreferenced: a waiting judge never keeps a stopping heart alive.
      const timer = setTimeout(resolve, Math.min(untilReset, minutes * 60_000));
      timer.unref();
      wait = {
        project,
        runtime: refusal.runtime,
        window: refusal.window,
        wake: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      this.judgeWaits.add(wait);
    });
    // In the Boros Head chat the wait is its narration only, from the quota.refused event (boros#314, boros#1600);
    // a free or a card chat (ADR 0027) is still told when its questions are answered.
    if (first && headId !== this.borosHeadId(project)) {
      const at = new Date(now + untilReset).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      });
      this.sessionMessage(
        project,
        headId,
        `Paused: the runtime's ${refusal.window} quota is used up. The judge answers these questions by itself at ${at}; boros tries again every ${minutes} minutes in case it resets early.`,
      );
    }
    await woken;
    if (wait) this.judgeWaits.delete(wait);
  }

  /** End matching judge waits now; returns one "interview" for each. */
  wakeJudges(this: Heart, match: PauseMatch): string[] {
    const hits = [...this.judgeWaits].filter((w) =>
      "project" in match
        ? w.project === match.project
        : w.runtime === match.runtime && w.window === match.window,
    );
    for (const wait of hits) wait.wake();
    return hits.map(() => "interview");
  }

  /** A research session decides an interview question; the project's checkout is its read-only workspace. */
  researchInterview(this: Heart, project: Project, q: JudgeQuestion) {
    const repo = project.repos[0];
    if (!repo) throw new Error(`project ${project.slug} has no repository`);
    return this.decisions.research({
      project,
      card: null,
      risk: "medium",
      worktree: repo.path,
      readDirs: project.repos.slice(1).map((r) => r.path),
      brief: projectContext(project, this.prey, this.d.paths.references),
      report: {
        status: "research_request",
        summary: q.text,
        question: q.text,
        options: q.options,
        recommendation: q.recommended,
        kind: q.kind,
        decisions: [],
        lessons: [],
        findings: [],
      },
    });
  }

  /**
   * The session supervision gave an interview's attempt up (HEART-123): it stalled past the ladder or reached its cap
   * twice. Like an interview whose actions kept failing, it leaves its slot, its chat says so and the digest says why;
   * the user's next message in the chat starts a new attempt.
   */
  interviewEscalated(this: Heart, projectSlug: string | null, sessionId: string, reason: string): void {
    const why = `boros's supervision gave its turn up: ${reason}`;
    this.interviews.giveUp(sessionId, why.replace(/\s+/g, " ").slice(0, 300));
    this.sessionMessage(
      projectSlug,
      sessionId,
      `The interview stopped: ${why}. This chat stays open for you; write in it to go on.`,
    );
    if (projectSlug) this.hub.publish({ type: "digest.updated", project: projectSlug }, projectSlug);
  }

  /** An interview's actions kept failing: it leaves its slot, its chat says so and the digest says why. */
  interviewGaveUp(
    this: Heart,
    projectSlug: string | null,
    sessionId: string,
    failures: string[],
    retries: number,
  ): void {
    const why = `its head's actions still failed after ${retries} retr${retries === 1 ? "y" : "ies"}: ${failures.join("; ")}`;
    this.interviews.giveUp(sessionId, why.replace(/\s+/g, " ").slice(0, 300));
    this.sessionMessage(
      projectSlug,
      sessionId,
      `lick all moved on: ${why}. This chat stays open for you; the digest lists it.`,
    );
    if (projectSlug) this.hub.publish({ type: "digest.updated", project: projectSlug }, projectSlug);
  }
}
