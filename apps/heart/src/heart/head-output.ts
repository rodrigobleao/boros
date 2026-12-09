import { randomUUID } from "node:crypto";
import { commandLine, type RunCommandAction } from "@boros/shared";
import type { Heart } from "../heart";
import {
  actionCards,
  dependsOnFailed,
  type HeadAction,
  needsTap,
  parseQuestions,
  resolveActionRefs,
} from "../sessions/protocol";
import {
  actionName,
  describeAction,
  type FailedAction,
  inRunOrder,
  type PendingAction,
  readActions,
} from "./support";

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
    const questions = parseQuestions(text);
    if (questions && "error" in questions)
      this.noteForHead(projectSlug, `Questions block rejected: ${questions.error}`, sessionId);
    const blocks = readActions(text);
    const actions = blocks.flatMap((b) => ("action" in b ? [b.action] : []));
    for (const b of blocks)
      if ("refused" in b) this.noteForHead(projectSlug, `${b.name} rejected: ${b.refused}`, sessionId);
    // An autonomous chat: nobody reads it, so what waits for the user frees a lick all interview's slot.
    const autonomous =
      sessionId !== undefined && this.sessions.chatMode(sessionId) === "autonomous" ? sessionId : null;
    const failures: string[] = [];
    const results: string[] = [];
    // What the head called the cards it creates here → the ids the heart gave them.
    const assigned = new Map<string, string>();
    // What did not happen, so that nothing building on it runs either (FIX-49).
    const failed: FailedAction[] = [];
    for (const block of inRunOrder(blocks)) {
      if ("refused" in block) {
        failed.push({ name: block.name, why: block.refused, cards: block.cards });
        continue;
      }
      const requested = block.action;
      // Later actions name this message's new cards by placeholder; create_cards resolves its own.
      const action = resolveActionRefs(requested, assigned);
      const sent = actionCards(requested);
      const resolved = actionCards(action);
      const cards = {
        changes: [...new Set([...sent.changes, ...resolved.changes])],
        names: [...new Set([...sent.names, ...resolved.names])],
      };
      const name = actionName(action.action, cards.changes);
      const blocker = failed.find((f) => dependsOnFailed(action, cards, f.cards));
      if (blocker) {
        const skipped = `${name} not run: it depends on ${blocker.name}, which failed: ${blocker.why.replace(/\.$/, "")}. Fix that and send both again.`;
        this.d.log?.warn(`${projectSlug ?? "the global chat"}: ${skipped}`);
        failures.push(skipped);
        this.noteForHead(projectSlug, skipped, sessionId);
        // What depends on this one is held back for the same cause.
        failed.push({ ...blocker, cards });
        continue;
      }
      if (action.action === "run_command") {
        const refused = !projectSlug
          ? "commands run from a project's chat"
          : reporting && !action.offer
            ? "you are reporting a command's result; run another only when the user asks"
            : null;
        if (refused) {
          this.noteForHead(projectSlug, `run_command rejected: ${refused}`, sessionId);
          continue;
        }
        if (!action.offer) {
          results.push(await this.runForHead(projectSlug, action));
          continue;
        }
      }
      if (needsTap(action)) {
        const id = randomUUID();
        const summary = describeAction(action) + this.unknownCards(projectSlug, action);
        this.pendingActions.set(id, {
          project: projectSlug,
          sessionId: sessionId ?? null,
          action,
          confirm: "tap",
          summary,
        });
        this.hub.publish({ type: "actions.updated" }, projectSlug);
        this.notify(
          "head.question",
          "Confirm in the chat",
          summary.slice(0, 200),
          projectSlug ? `/p/${projectSlug}` : "/",
        );
        this.systemMessage(projectSlug, `Waiting for your confirmation: ${summary}`, sessionId);
        if (autonomous) this.interviews.waiting(autonomous);
        continue;
      }
      if (
        action.action === "release" ||
        action.action === "create_project" ||
        action.action === "start_rescue"
      ) {
        const id = `${Date.now()}-${this.pendingActions.size}`;
        this.pendingActions.set(id, {
          project: projectSlug,
          sessionId: sessionId ?? null,
          action,
          confirm: "biometric",
          summary: describeAction(action),
        });
        this.hub.publish({ type: "actions.updated" }, projectSlug);
        this.notify(
          "head.question",
          "Approval needed",
          `${action.action} is waiting for your confirmation`,
          projectSlug ? `/p/${projectSlug}` : "/",
        );
        this.systemMessage(
          projectSlug,
          `"${action.action}" needs your confirmation (Face ID) in the approvals panel.`,
          sessionId,
        );
        if (autonomous) this.interviews.waiting(autonomous);
        continue;
      }
      // Run at once (ADR 0026); a head that names cards the project does not have is told so.
      const unknown = this.unknownCards(projectSlug, action, [...assigned.values()]);
      if (unknown) this.noteForHead(projectSlug, unknown.trim(), sessionId);
      try {
        await this.execute(projectSlug, action, sessionId, assigned);
      } catch (e) {
        const ids = action.action === "create_cards" ? action.cards.map((c) => c.id) : [];
        const why = e instanceof Error ? e.message : String(e);
        this.d.log?.warn(`${action.action} in ${projectSlug ?? "the global chat"} failed: ${why}`);
        const failure = `${actionName(action.action, ids)} failed: ${why}`;
        failures.push(failure);
        this.noteForHead(projectSlug, failure, sessionId);
        // Cards a create_cards made before it failed are there to build on.
        const missing = cards.changes.filter((id) => !assigned.has(id));
        failed.push({ name, why, cards: { ...cards, changes: missing } });
      }
    }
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
    else if (results.length > 0 && headId) await this.reportCommands(headId, results, round);
  }

  /** Run the command a head's action names; resolves to what happened, also when it failed. */
  async runForHead(this: Heart, projectSlug: string | null, action: RunCommandAction): Promise<string> {
    const line = commandLine(action);
    const [command, arg] =
      action.command === "lick_all"
        ? (["lick", action.lane ? `all ${action.lane}` : "all"] as const)
        : ([action.command, action.card] as const);
    try {
      return `${line}: ${await this.command(projectSlug, command, arg)}`;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.log?.warn(`${line} in ${projectSlug ?? "the global chat"} failed: ${why}`);
      return `${line} failed: ${why}`;
    }
  }

  /** Give a head the results of the commands it ran in a new turn, so it tells the user what really happened. */
  async reportCommands(this: Heart, sessionId: string, results: string[], round: number): Promise<void> {
    const info = this.sessions.get(sessionId);
    if (!info || info.state === "ended" || info.chat?.archivedAt) return;
    await this.headTurn(
      info,
      `Result of the command(s) you ran:\n${results.map((r) => `- ${r}`).join("\n")}\n\nTell the user what happened; when nothing started, say so.`,
      "heart",
      { round, reporting: true },
    );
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
    try {
      await this.execute(pending.project, pending.action, pending.sessionId ?? undefined);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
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
  ): Promise<void> {
    // One batch at a time per project, so the issues of two chats are not interleaved.
    if (action.action === "create_cards")
      return this.serialized(`create:${action.project ?? projectSlug ?? ""}`, () =>
        this.executeNow(projectSlug, action, origin, assigned),
      );
    return this.executeNow(projectSlug, action, origin, assigned);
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
