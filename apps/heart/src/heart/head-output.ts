import { commandLine, type RunCommandAction } from "@boros/shared";
import { confirmationSettled, handleAnalysisOutput } from "../analysis/session";
import type { Heart } from "../heart";
import { type HeadAction, parseQuestions } from "../sessions/protocol";
import { replacing } from "./actions";
import { AUTONOMOUS_ROUNDS, type HeadBlock, inRunOrder, type PendingAction, readActions } from "./support";

/** Each action of a message once (FIX-132): a block the head wrote twice in it is the same action. */
function distinct(blocks: HeadBlock[]): HeadBlock[] {
  return [...new Map(blocks.map((b) => [JSON.stringify(b), b])).values()];
}

/** Reading a head's reply: its commands and card actions, and the actions waiting for a tap. */
export class HeartHeadOutput {
  /**
   * Execute or queue the privileged actions a head requested. Card actions run at once and go in the undo log
   * (ADR 0026); an adoption waits for a tap; release, create_project and start_rescue wait for Face ID.
   * Refused actions and an invalid questions block are reported back to the head.
   */
  async handleHeadOutput(
    this: Heart,
    projectSlug: string | null,
    text: string,
    sessionId?: string,
    round = 0,
    /** The head is answering the result of its own commands: it runs no further one. */
    reporting = false,
  ): Promise<void> {
    // An analysis chat's session never acts: its reply is a report, or a follow-up answer (HEART-83).
    if (sessionId && (await handleAnalysisOutput(this, sessionId, text, round))) return;
    const questions = parseQuestions(text);
    if (questions && "error" in questions)
      this.noteForHead(projectSlug, `Questions block rejected: ${questions.error}`, sessionId);
    const written = readActions(text);
    const blocks = distinct(written);
    if (blocks.length < written.length)
      this.d.log?.warn(
        `${projectSlug ?? "the global chat"}: ${written.length - blocks.length} action(s) written twice in one message run once`,
      );
    const actions = blocks.flatMap((b) => ("action" in b ? [b.action] : []));
    for (const b of blocks)
      if ("refused" in b) this.noteForHead(projectSlug, `${b.name} rejected: ${b.refused}`, sessionId);
    // An autonomous chat: nobody reads it, so what waits for the user frees a lick all interview's slot.
    const autonomous =
      sessionId !== undefined && this.sessions.chatMode(sessionId) === "autonomous" ? sessionId : null;
    // Persisted before the first one runs: each gets a result, also across a restart (FIX-104).
    const batch =
      blocks.length > 0
        ? this.openBatch(projectSlug, sessionId, inRunOrder(blocks), reporting, this.userAskedIn(sessionId))
        : null;
    // A card this message cancels is being replaced: a new card of it never joins it (HEART-109).
    const done = replacing(
      this,
      actions.flatMap((a) => (a.action === "cancel_card" ? [`${projectSlug}/${a.card}`] : [])),
    );
    const { results, failures } = batch
      ? await this.runBatch(batch).finally(done)
      : { results: [], failures: [] };
    if (!batch) done();
    // The head hears the command results below; a restart before that tells them to the chat.
    if (batch && results.length === 0) this.settleBatch(batch);
    if (autonomous && actions.length > 0 && failures.length === 0)
      this.interviews.actionsSucceeded(autonomous);
    // In autonomous mode the judge answers the questions; in manual mode (the default) they wait for the user.
    const headId = sessionId ?? (projectSlug ? this.heads.get(projectSlug) : undefined);
    const judged =
      questions &&
      "groups" in questions &&
      projectSlug &&
      headId &&
      this.sessions.chatMode(headId) === "autonomous"
        ? questions.groups
        : null;
    // A lick all interview's head hears its failed actions and tries again; nobody else would tell it (FIX-25).
    const retry = autonomous && failures.length > 0 ? this.interviews.actionFailed(autonomous) : null;
    if (autonomous && retry?.kind === "give_up")
      this.interviewGaveUp(projectSlug, autonomous, failures, retry.retries);
    const retrying = !judged && autonomous && retry?.kind === "retry";
    // Another turn follows: the command results reach the head with it.
    if (judged || retrying) for (const result of results) this.noteForHead(projectSlug, result, sessionId);
    if (judged && projectSlug && headId) await this.answerForUser(projectSlug, headId, judged, round);
    // A judged round already brings the failures to the head with its answers.
    else if (autonomous && retry?.kind === "retry")
      await this.retryActions(autonomous, failures, retry, round);
    else if (
      headId &&
      (results.length > 0 || (failures.length > 0 && !autonomous && !reporting && round < AUTONOMOUS_ROUNDS))
    )
      await this.reportCommands(headId, results, round, failures);
    if (batch && results.length > 0) this.settleBatch(batch);
  }

  /**
   * Run the command a head's action names; resolves to what happened, also when it failed. `asked`: the user asked
   * for it in that chat (their message or their tap): without it eat, bask and resume are refused (FIX-232).
   */
  async runForHead(
    this: Heart,
    projectSlug: string | null,
    action: RunCommandAction,
    asked: boolean,
  ): Promise<string> {
    const line = commandLine(action);
    const [command, arg] =
      action.command === "lick_all"
        ? (["lick", action.lane ? `all ${action.lane}` : "all"] as const)
        : ([action.command, action.card] as const);
    try {
      return `${line}: ${await this.command(projectSlug, command, arg, "head", asked)}`;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.log?.warn(`${line} in ${projectSlug ?? "the global chat"} failed: ${why}`);
      return `${line} failed: ${why}`;
    }
  }

  /** Give a head the results of the commands it ran in a new turn, so it tells the user what really happened. */
  async reportCommands(
    this: Heart,
    sessionId: string,
    results: string[],
    round: number,
    failures: string[] = [],
  ): Promise<void> {
    const info = this.sessions.get(sessionId);
    if (!info || info.state === "ended" || info.chat?.archivedAt) return;
    const told =
      results.length > 0
        ? `Result of the command(s) you ran:\n${results.map((r) => `- ${r}`).join("\n")}`
        : "";
    // A batch that ended with a failed or not-run action stalls until the head hears it and sends it again (FIX-242).
    const failed =
      failures.length > 0
        ? `${told ? "\n\n" : ""}Your last action(s) failed or did not run:\n${failures.map((f) => `- ${f}`).join("\n")}\n\nFix the cause and send what is still needed again, or tell the user why you cannot.`
        : "";
    // The turn's facts carried the failures already; they stay for the user's next message too, so the head
    // still hears them there if this turn's answer did not take them in (FIX-242).
    await this.headTurn(
      info,
      `${told}${failed}${results.length > 0 ? "\n\nTell the user what happened; when nothing started, say so." : ""}`,
      "heart",
      results.length > 0 ? { round, reporting: true } : { round: round + 1 },
    );
    if (failures.length > 0)
      this.headNotes.set(info.id, [...(this.headNotes.get(info.id) ?? []), ...failures]);
  }

  /** Send an interview's head its failed actions' errors in a new turn, so it can fix them and send them again. */
  async retryActions(
    this: Heart,
    sessionId: string,
    failures: string[],
    retry: { retry: number; max: number },
    round: number,
  ): Promise<void> {
    const info = this.sessions.get(sessionId);
    if (!info || info.state === "ended" || info.chat?.archivedAt) return;
    await this.headTurn(
      info,
      `Your last action(s) failed:\n${failures.map((f) => `- ${f}`).join("\n")}\n\nFix the cause and send them again (retry ${retry.retry} of ${retry.max}).`,
      "heart",
      { round },
    );
  }

  /**
   * Everything waiting for the user: head actions and fangs' write requests. `confirm` says how: a tap (an adoption)
   * or Face ID / Touch ID (release, create_project, start_rescue, protected writes). Other card actions never wait:
   * they run at once and are audited in the digest (ADR 0026).
   */
  listPendingActions(this: Heart): PendingAction[] {
    return [
      ...[...this.pendingActions.entries()].map(([id, v]) => ({ id, ...v })),
      ...this.runner.pendingWrites().map((request) => ({
        id: request.id,
        project: request.project,
        sessionId: this.runner.fangOf(request.project, request.card) ?? null,
        confirm: "biometric" as const,
        summary: `${request.card}: write ${request.files.map((f) => f.path).join(", ")} (${request.label})`,
        action: { action: "write_request" as const, request },
      })),
      ...this.runner.pendingScopes().map((request) => ({
        id: request.id,
        project: request.project,
        sessionId: this.runner.fangOf(request.project, request.card) ?? null,
        confirm: "tap" as const,
        summary: `Widen ${request.card}'s write scope with: ${request.paths.join(", ")}. The fang asks: ${request.question}`,
        action: { action: "widen_scope" as const, request },
      })),
    ];
  }

  /** How a pending action must be confirmed, or null if there is no such action. */
  confirmation(this: Heart, id: string): "tap" | "biometric" | null {
    return this.listPendingActions().find((a) => a.id === id)?.confirm ?? null;
  }

  async approveAction(this: Heart, id: string): Promise<void> {
    if (this.runner.decideWrite(id, { kind: "approved" })) return;
    if (this.runner.decideScope(id, { kind: "approved" })) return;
    const pending = this.pendingActions.get(id);
    if (!pending) throw new Error("no such pending action");
    this.pendingActions.delete(id);
    this.hub.publish({ type: "actions.updated" }, pending.project);
    this.confirmedAction(id, "running");
    confirmationSettled(this, pending.sessionId, id, "started");
    try {
      await this.execute(pending.project, pending.action, pending.sessionId ?? undefined);
      this.confirmedAction(id, "done");
      confirmationSettled(this, pending.sessionId, id, { ok: true });
    } catch (e) {
      this.confirmedAction(id, "failed");
      const why = e instanceof Error ? e.message : String(e);
      confirmationSettled(this, pending.sessionId, id, { ok: false, why });
      this.d.log?.warn(
        `confirmed ${pending.action.action} in ${pending.project ?? "the global chat"} failed: ${why}`,
      );
      this.noteForHead(
        pending.project,
        `${pending.summary} — failed: ${why}`,
        pending.sessionId ?? undefined,
      );
      throw e;
    }
  }

  /** The user refused a pending action: nothing happens, and the fang or the head is told. */
  rejectAction(this: Heart, id: string): void {
    if (this.runner.decideWrite(id, { kind: "rejected" })) return;
    if (this.runner.decideScope(id, { kind: "rejected" })) return;
    const pending = this.pendingActions.get(id);
    if (!pending) throw new Error("no such pending action");
    this.pendingActions.delete(id);
    this.hub.publish({ type: "actions.updated" }, pending.project);
    this.confirmedAction(id, "not_run");
    confirmationSettled(this, pending.sessionId, id, { ok: false, why: "you rejected it" });
    this.noteForHead(
      pending.project,
      `The user rejected: ${pending.summary}`,
      pending.sessionId ?? undefined,
    );
  }

  /** Run a head action. Results go to `origin`, the chat that asked, or the Boros Head without one. */
  execute(
    this: Heart,
    projectSlug: string | null,
    action: HeadAction,
    origin?: string,
    assigned = new Map<string, string>(),
    /** Whether the user asked for it (FIX-232), as its batch recorded; without, read from the chat's last turn. */
    asked?: boolean,
  ): Promise<void> {
    // One batch at a time per project, so the issues of two chats are not interleaved.
    if (action.action === "create_cards" || action.action === "create_spec")
      return this.serialized(
        `create:${(action.action === "create_cards" ? action.project : undefined) ?? projectSlug ?? ""}`,
        () => this.executeNow(projectSlug, action, origin, assigned, asked),
      );
    return this.executeNow(projectSlug, action, origin, assigned, asked);
  }

  async serialized<T>(this: Heart, key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.serial.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.serial.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.serial.get(key) === tail) this.serial.delete(key);
    }
  }
}
