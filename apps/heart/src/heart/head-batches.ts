import { randomUUID } from "node:crypto";
import { type Card, commandLine } from "@boros/shared";
import { z } from "zod";
import type { Heart } from "../heart";
import { actAsGrooming } from "../loops/grooming";
import { groomingProject, interruptedGrooming, refuseOutsideGrooming } from "../loops/grooming-guard";
import { BOROS_SLUG, PREY_SLUG } from "../projects";
import { actionCards, dependsOnFailed, HeadAction, needsTap, resolveActionRefs } from "../sessions/protocol";
import { holdsChanges, replacing } from "./actions";
import {
  actionName,
  describeAction,
  describeHeartAction,
  type FailedAction,
  type HeadBlock,
} from "./support";

/**
 * The actions of one head message, persisted (FIX-104): each one ends done, failed or not run, and says so in the
 * chat that sent it, also across a restart of the heart.
 */

type ActionState = "pending" | "running" | "waiting" | "done" | "failed" | "not_run";

const StoredCards = z.object({ changes: z.array(z.string()), names: z.array(z.string()) });
const StoredBlocker = z.object({ name: z.string(), why: z.string(), cards: StoredCards });
const StoredAssigned = z.array(z.tuple([z.string(), z.string()]));
/** An action as its row keeps it until it ends, with whether the user asked for it (absent before HEART-133). */
const StoredBlock = z.object({ action: HeadAction, asked: z.boolean().optional() });

interface BatchRow {
  id: string;
  project: string | null;
  session_id: string | null;
  reporting: number;
  assigned: string;
  settled: number;
  created_at: string;
}

interface ActionRow {
  batch: string;
  position: number;
  name: string;
  block: string;
  state: ActionState;
  result: string | null;
  blocker: string | null;
  pending_id: string | null;
}

/** How the batch's run went: what the head still has to be told or do. */
export interface BatchOutcome {
  /** The results of the commands the head ran: it reports them in a new turn. */
  results: string[];
  failures: string[];
}

/** Finished batches are kept this long. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** How far a card's creation time (the issue's, on GitHub) may lag behind the batch that asked for it. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000;

const withoutPeriod = (why: string): string => why.replace(/\.$/, "");
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const sameTitle = (title: string): string =>
  title.replace(/\b[A-Z][A-Z0-9]*-(?:\d+\b|\?[A-Za-z0-9]+)/g, "#");

/** How the facts and the chat name an action. */
function blockName(block: HeadBlock): string {
  if (!("action" in block)) return block.name;
  const { action } = block;
  if (action.action === "run_command") return actionName(action.action, [commandLine(action)]);
  return actionName(action.action, actionCards(action).changes);
}

export class HeartHeadBatches {
  /** Persist a message's blocks, in the order they run. Refused ones are already answered: they only block. */
  openBatch(
    this: Heart,
    project: string | null,
    sessionId: string | undefined,
    blocks: HeadBlock[],
    reporting: boolean,
    /**
     * Whether the user asked for these actions (FIX-232): read once, from the turn they come from, and kept with each
     * action, so neither a note the heart writes in the chat while the batch runs nor a restart changes it.
     */
    asked: boolean,
  ): string {
    const id = randomUUID();
    const db = this.d.db;
    this.liveBatches.add(id);
    db.tx(() => {
      db.run(
        `DELETE FROM head_batches WHERE settled = 1 AND created_at < ? AND NOT EXISTS (
           SELECT 1 FROM head_actions a WHERE a.batch = head_batches.id AND a.state IN ('pending', 'running', 'waiting'))`,
        new Date(this.now().getTime() - KEEP_MS).toISOString(),
      );
      db.run(
        "INSERT INTO head_batches (id, project, session_id, reporting, created_at) VALUES (?, ?, ?, ?, ?)",
        id,
        project,
        sessionId ?? null,
        reporting ? 1 : 0,
        this.now().toISOString(),
      );
      for (const [position, block] of blocks.entries()) {
        const refused = "refused" in block;
        db.run(
          "INSERT INTO head_actions (batch, position, name, block, state, result, blocker) VALUES (?, ?, ?, ?, ?, ?, ?)",
          id,
          position,
          blockName(block),
          refused ? "" : JSON.stringify({ ...block, asked }),
          refused ? "not_run" : "pending",
          refused ? block.refused : null,
          refused ? JSON.stringify({ name: block.name, why: block.refused, cards: block.cards }) : null,
        );
      }
    });
    return id;
  }

  /** The batch's results reached the chat: a restart has nothing more to tell about them. */
  settleBatch(this: Heart, id: string): void {
    this.d.db.run("UPDATE head_batches SET settled = 1 WHERE id = ?", id);
    this.liveBatches.delete(id);
  }

  /** Run what is left of a batch, in order; an action building on one that did not happen is not run (FIX-49). */
  async runBatch(this: Heart, id: string): Promise<BatchOutcome> {
    const db = this.d.db;
    const batch = db.get<BatchRow>("SELECT * FROM head_batches WHERE id = ?", id);
    if (!batch) throw new Error(`no action batch ${id}`);
    const rows = db.all<ActionRow>("SELECT * FROM head_actions WHERE batch = ? ORDER BY position", id);
    // What the head called the cards it creates here → the ids the heart gave them.
    const assigned = new Map(StoredAssigned.parse(JSON.parse(batch.assigned)));
    // What did not happen, so that nothing building on it runs either (FIX-49).
    const failed: FailedAction[] = [];
    const outcome: BatchOutcome = { results: [], failures: [] };
    const groomed = groomingProject(db, batch.session_id);
    const grooming = groomed && batch.session_id ? { project: groomed, session: batch.session_id } : null;
    for (const row of rows) {
      if (row.state !== "pending" && row.state !== "running") {
        if (row.blocker) failed.push(StoredBlocker.parse(JSON.parse(row.blocker)));
        continue;
      }
      try {
        // A grooming session's action runs as grooming's: the undo log marks what it records (boros#1190).
        await actAsGrooming(grooming, () => this.runAction(batch, row, assigned, failed, outcome));
      } catch (e) {
        const why = reasonOf(e);
        this.d.log?.warn(`${row.name} in ${batch.project ?? "the global chat"} failed: ${why}`);
        const failure = `${row.name} failed: ${why}`;
        outcome.failures.push(failure);
        this.noteForHead(batch.project, failure, batch.session_id ?? undefined);
        this.endAction(row, "failed", failure);
      } finally {
        db.run("UPDATE head_batches SET assigned = ? WHERE id = ?", JSON.stringify([...assigned]), id);
      }
    }
    return outcome;
  }

  /**
   * An action the head called as a tool (HEART-133): the same persisted one-action batch the fenced-block path runs,
   * so the undo log, the digest and a restart's recovery are the same. Resolves, in the head's turn, to what happened:
   * its result, why it was refused or failed, or that it waits for the user (it settles when they confirm).
   */
  async toolAction(
    this: Heart,
    project: string | null,
    sessionId: string,
    action: HeadAction,
  ): Promise<string> {
    // Called in the head's turn: whether the user asked is that turn's, read before anything else lands in the chat.
    const id = this.openBatch(
      project,
      sessionId,
      [{ action }],
      false,
      this.userAskedIn(sessionId, "running"),
    );
    const done = replacing(this, action.action === "cancel_card" ? [`${project}/${action.card}`] : []);
    try {
      const outcome = await this.runBatch(id).finally(done);
      const db = this.d.db;
      const row = db.get<Pick<ActionRow, "name" | "state" | "result">>(
        "SELECT name, state, result FROM head_actions WHERE batch = ? AND position = 0",
        id,
      );
      const batch = db.get<Pick<BatchRow, "assigned">>("SELECT assigned FROM head_batches WHERE id = ?", id);
      const made = StoredAssigned.parse(JSON.parse(batch?.assigned ?? "[]"));
      if (!row) return `${action.action} left no record`;
      if (row.state === "waiting")
        return `${row.name} is waiting for the user's confirmation (${describeAction(action)}). It runs when they confirm; you are told if it fails.`;
      if (row.state === "done") {
        if (this.sessions.chatMode(sessionId) === "autonomous") this.interviews.actionsSucceeded(sessionId);
        const ids =
          made.length > 0
            ? ` Cards made: ${made.map(([sent, card]) => `${sent} → ${card}`).join(", ")}.`
            : "";
        return `${row.result ?? `${row.name} done.`}${ids}`;
      }
      return row.result ?? outcome.failures.join("; ") ?? `${row.name} did not run`;
    } finally {
      this.settleBatch(id);
    }
  }

  /** One pending action of a batch, or one a restart interrupted while it ran. */
  async runAction(
    this: Heart,
    batch: BatchRow,
    row: ActionRow,
    assigned: Map<string, string>,
    failed: FailedAction[],
    outcome: BatchOutcome,
  ): Promise<void> {
    const project = batch.project;
    const sessionId = batch.session_id ?? undefined;
    const interrupted = row.state === "running";
    const stored = StoredBlock.parse(JSON.parse(row.block));
    const requested = stored.action;
    // A batch of before HEART-133 kept no answer: it is read from the chat, as it was then.
    const asked = stored.asked ?? this.userAskedIn(sessionId);
    // Later actions name this message's new cards by placeholder; create_cards resolves its own.
    let action = resolveActionRefs(requested, assigned);
    const sent = actionCards(requested);
    const resolved = actionCards(action);
    const cards = {
      changes: [...new Set([...sent.changes, ...resolved.changes])],
      names: [...new Set([...sent.names, ...resolved.names])],
    };
    const name = actionName(action.action, cards.changes);
    const blocker = failed.find((f) => dependsOnFailed(action, cards, f.cards));
    if (blocker) {
      const skipped = `${name} not run: it depends on ${blocker.name}, which failed: ${withoutPeriod(blocker.why)}. Fix that and send both again.`;
      this.d.log?.warn(`${project ?? "the global chat"}: ${skipped}`);
      outcome.failures.push(skipped);
      this.noteForHead(project, skipped, sessionId);
      // What depends on this one is held back for the same cause.
      const held = { ...blocker, cards };
      failed.push(held);
      this.endAction(row, "not_run", skipped, held);
      return;
    }
    // A kill switch covering the project refuses every head action (HEART-36); the global one covers every chat.
    const target = action.action === "create_cards" ? (action.project ?? project) : project;
    const killed = this.safety.killReason(target);
    if (killed) {
      const refused = `${name} refused: ${killed}`;
      this.noteForHead(project, refused, sessionId);
      outcome.failures.push(refused);
      failed.push({ name, why: killed, cards });
      this.endAction(row, "not_run", refused);
      return;
    }
    // A grooming session sends only create_cards, update_card and cancel_card (ADR 0104): anything else is refused
    // here, before a command runs or an action waits for the user.
    const outside = refuseOutsideGrooming(this, sessionId, action);
    if (outside) {
      this.noteForHead(project, outside, sessionId);
      outcome.failures.push(outside);
      failed.push({ name, why: outside, cards });
      this.endAction(row, "failed", outside);
      return;
    }
    if (action.action === "run_command") {
      const refused = !project
        ? "commands run from a project's chat"
        : batch.reporting && !action.offer
          ? "you are reporting a command's result; run another only when the user asks"
          : // Without a card, running it again could start a second one.
            interrupted && !action.offer && action.command === "bite" && !action.card
            ? "boros restarted while it ran, so a card may already have started; check before asking again"
            : null;
      if (refused) {
        this.noteForHead(project, `run_command rejected: ${refused}`, sessionId);
        this.endAction(row, "not_run", refused);
        return;
      }
      if (!action.offer) {
        this.startAction(row);
        // Only a turn that answers the user's message may change the eat state (FIX-232).
        const result = await this.runForHead(project, action, asked);
        outcome.results.push(result);
        const bad = result.startsWith(`${commandLine(action)} failed:`);
        this.endAction(row, bad ? "failed" : "done", result);
        return;
      }
    }
    // Waits for the user's tap (an adoption, an offered command) or Face ID.
    if (
      needsTap(action) ||
      action.action === "release" ||
      action.action === "create_project" ||
      action.action === "start_rescue"
    ) {
      this.queueForUser(project, sessionId, action, row);
      return;
    }
    this.startAction(row);
    if (!interrupted) this.stampAudit(batch, row, action);
    try {
      // The card it names by `#12`, `repo#12` or an old id, as the card's own id (HEART-152); unknown ones fail here.
      action = await this.resolveActionCards(project, action);
      if (interrupted) {
        // What a grooming action made before the restart is counted and audited first (ADR 0104); its split, once
        // saved, is not run a second time.
        const split = await interruptedGrooming(this, sessionId, action);
        if (split) {
          this.noteForHead(project, split, sessionId);
          this.endAction(row, "done", split);
          return;
        }
        const found = await this.effectOf(batch, action, assigned, row);
        if (found && "done" in found) {
          // A heart action's own restart announcement is the only message about how it went.
          if (!found.quiet) this.noteForHead(project, found.done, sessionId);
          this.endAction(row, "done", found.done);
          return;
        }
        if (found) action = found.rest;
        // The chat's head ended with the old process; a fetch answers it with a turn.
        if (action.action === "fetch_reference" && sessionId) this.reviveForResult(sessionId);
      }
      // Run at once (ADR 0026); a head that names cards the project does not have is told so.
      const unknown = this.unknownCards(project, action, [...assigned.values()]);
      if (unknown) this.noteForHead(project, unknown.trim(), sessionId);
      await this.execute(project, action, sessionId, assigned, asked);
      this.endAction(row, "done");
    } catch (e) {
      const ids = action.action === "create_cards" ? action.cards.map((c) => c.id) : [];
      const why = reasonOf(e);
      this.d.log?.warn(`${action.action} in ${project ?? "the global chat"} failed: ${why}`);
      const failure = `${actionName(action.action, ids)} failed: ${why}`;
      outcome.failures.push(failure);
      this.noteForHead(project, failure, sessionId);
      // Cards a create_cards made before it failed are there to build on.
      const missing = cards.changes.filter((id) => !assigned.has(id));
      const held = { name, why, cards: { ...cards, changes: missing } };
      failed.push(held);
      this.endAction(row, "failed", failure, held);
    }
  }

  startAction(this: Heart, row: ActionRow): void {
    this.d.db.run(
      "UPDATE head_actions SET state = 'running' WHERE batch = ? AND position = ?",
      row.batch,
      row.position,
    );
  }

  /**
   * What identifies this action's audit entry if the restart it causes cuts it short: the entries the chat's project
   * already had when the action began. The row (batch and position) carries them in its `result`, which a running
   * action does not use; an entry of the action's summary that is not among them was made by this action.
   */
  stampAudit(this: Heart, batch: BatchRow, row: ActionRow, action: HeadAction): void {
    const slug = auditProject(this, batch, action);
    if (!slug) return;
    const seen = this.undoLog
      .list(slug)
      .filter((e) => e.at >= batch.created_at)
      .map((e) => e.id);
    this.d.db.run(
      "UPDATE head_actions SET result = ? WHERE batch = ? AND position = ?",
      JSON.stringify({ audit: seen }),
      row.batch,
      row.position,
    );
  }

  /** The action's end; its payload is no longer needed. */
  endAction(
    this: Heart,
    row: Pick<ActionRow, "batch" | "position">,
    state: "done" | "failed" | "not_run",
    result?: string,
    blocker?: FailedAction,
  ): void {
    this.d.db.run(
      "UPDATE head_actions SET state = ?, result = ?, blocker = ?, block = '' WHERE batch = ? AND position = ?",
      state,
      result ?? null,
      blocker ? JSON.stringify(blocker) : null,
      row.batch,
      row.position,
    );
  }

  /** Put an action in the chat to be confirmed with a tap or Face ID. */
  queueForUser(
    this: Heart,
    project: string | null,
    sessionId: string | undefined,
    action: HeadAction,
    row: ActionRow,
  ): void {
    const tap = needsTap(action);
    const id = tap ? randomUUID() : `${Date.now()}-${this.pendingActions.size}`;
    const summary = tap
      ? describeAction(action) + this.unknownCards(project, action)
      : describeAction(action);
    this.d.db.run(
      "UPDATE head_actions SET state = 'waiting', pending_id = ? WHERE batch = ? AND position = ?",
      id,
      row.batch,
      row.position,
    );
    this.pendingActions.set(id, {
      project,
      sessionId: sessionId ?? null,
      action,
      confirm: tap ? "tap" : "biometric",
      summary,
    });
    this.hub.publish({ type: "actions.updated" }, project);
    this.notify(
      "head.question",
      tap ? "Confirm in the chat" : "Approval needed",
      tap ? summary.slice(0, 200) : `${action.action} is waiting for your confirmation`,
      project ? `/p/${project}` : "/",
    );
    this.systemMessage(
      project,
      tap
        ? `Waiting for your confirmation: ${summary}`
        : `"${action.action}" needs your confirmation (Face ID) in the approvals panel.`,
      sessionId,
    );
    // An autonomous chat: nobody reads it, so what waits for the user frees a lick all interview's slot.
    if (sessionId !== undefined && this.sessions.chatMode(sessionId) === "autonomous")
      this.interviews.waiting(sessionId);
  }

  /** The user confirmed or refused a queued action: record how its row goes on. */
  confirmedAction(this: Heart, pendingId: string, state: "running" | "done" | "failed" | "not_run"): void {
    this.d.db.run("UPDATE head_actions SET state = ? WHERE pending_id = ?", state, pendingId);
  }

  /** The actions of a chat still running or about to, for the head's facts. */
  unfinishedActions(this: Heart, project: string | null, sessionId: string, current: boolean): string[] {
    return this.d.db
      .all<{ name: string }>(
        `SELECT a.name FROM head_actions a JOIN head_batches b ON b.id = a.batch
         WHERE a.state IN ('pending', 'running')
           AND (b.session_id = ? OR (? = 1 AND b.session_id IS NULL AND b.project IS ?))
         ORDER BY b.rowid, a.position`,
        sessionId,
        current ? 1 : 0,
        project,
      )
      .map((r) => r.name);
  }

  /** After a restart: finish, in the background, the batches the previous process left. */
  resumeHeadBatches(this: Heart): void {
    const left = this.d.db
      .all<{ id: string }>(
        `SELECT id FROM head_batches b WHERE settled = 0 OR EXISTS (
           SELECT 1 FROM head_actions a WHERE a.batch = b.id AND a.state IN ('running', 'waiting'))
         ORDER BY rowid`,
      )
      .map((r) => r.id)
      // A message that arrived while the heart recovered is being run by this process.
      .filter((id) => !this.liveBatches.has(id));
    if (left.length === 0) return;
    for (const id of left) this.liveBatches.add(id);
    const run = async () => {
      for (const id of left)
        await this.resumeBatch(id).catch((e: unknown) => this.problem(e, "resuming a head's actions"));
    };
    this.inBackground(run(), "resuming the heads' actions");
  }

  async resumeBatch(this: Heart, id: string): Promise<void> {
    const db = this.d.db;
    const batch = db.get<BatchRow>("SELECT * FROM head_batches WHERE id = ?", id);
    if (!batch) return;
    const project = batch.project;
    const sessionId = batch.session_id ?? undefined;
    // What was only waiting on the user, or ran because the user confirmed it, is never repeated by itself.
    const confirmations = db.all<ActionRow>(
      "SELECT * FROM head_actions WHERE batch = ? AND pending_id IS NOT NULL AND state IN ('running', 'waiting') ORDER BY position",
      id,
    );
    for (const row of confirmations) {
      const waiting = row.state === "waiting";
      const result = waiting
        ? `${row.name} not run: boros restarted before it was confirmed. Send it again.`
        : `${row.name} failed: boros restarted while it ran. Check whether it took effect before sending it again.`;
      this.noteForHead(project, result, sessionId);
      this.endAction(row, waiting ? "not_run" : "failed", result);
    }
    if (batch.settled) {
      this.liveBatches.delete(id);
      return;
    }
    // The head's notes were in the old process: it hears again what had ended, and the chat what it never got.
    const ended = db.all<ActionRow>(
      "SELECT * FROM head_actions WHERE batch = ? AND state IN ('done', 'failed', 'not_run') AND pending_id IS NULL ORDER BY position",
      id,
    );
    const key = sessionId ?? this.borosHeadId(project) ?? `none:${project ?? ""}`;
    for (const row of ended) {
      if (row.name.startsWith("Action run_command") && row.result)
        this.noteForHead(project, row.result, sessionId);
      else
        this.headNotes.set(key, [
          ...(this.headNotes.get(key) ?? []),
          row.result ?? `${row.name} was done before boros restarted.`,
        ]);
    }
    const outcome = await this.runBatch(id);
    for (const result of outcome.results) this.noteForHead(project, result, sessionId);
    if (
      sessionId !== undefined &&
      this.sessions.chatMode(sessionId) === "autonomous" &&
      outcome.failures.length === 0
    )
      this.interviews.actionsSucceeded(sessionId);
    this.settleBatch(id);
  }

  /**
   * Whether an action left to run in a batch names a card (one it creates included) or runs a command: such a batch waits for the boot's
   * card recovery before it resumes; any other runs at once (boros#1717).
   */
  batchNamesCards(this: Heart, id: string): boolean {
    const rows = this.d.db.all<Pick<ActionRow, "block">>(
      "SELECT block FROM head_actions WHERE batch = ? AND state IN ('pending', 'running') AND block != ''",
      id,
    );
    return rows.some((row) => {
      const stored = StoredBlock.safeParse(JSON.parse(row.block));
      if (!stored.success) return true;
      const { action } = stored.data;
      const cards = actionCards(action);
      return action.action === "run_command" || cards.changes.length > 0 || cards.names.length > 0;
    });
  }

  reviveForResult(this: Heart, sessionId: string): void {
    const info = this.sessions.get(sessionId);
    if (info?.kind === "head" && info.role !== "operator" && !info.chat?.archivedAt)
      this.reviveChat(sessionId);
  }

  /**
   * For an action the restart interrupted: what it already did. `done` says so; `rest` is what is left of a
   * create_cards that made some of its cards; null when nothing of it shows, so it runs.
   */
  async effectOf(
    this: Heart,
    batch: BatchRow,
    action: HeadAction,
    assigned: Map<string, string>,
    row: Pick<ActionRow, "result">,
  ): Promise<{ done: string; quiet?: boolean } | { rest: HeadAction } | null> {
    const done = (what: string) => ({ done: `${what} (it had taken effect before boros restarted).` });
    // An entry counts only when this action made it: after the batch opened and not among those its row saw at its
    // start (a row without that record, from before it existed, proves nothing).
    const own = (e: { id: string; at: string }): boolean => {
      const seen = seenAtStart(row.result);
      return seen !== null && e.at >= batch.created_at && !seen.has(e.id);
    };
    switch (action.action) {
      case "create_cards": {
        const target = action.project ?? batch.project;
        if (!target || (target !== batch.project && target !== PREY_SLUG)) return null;
        const since = Date.parse(batch.created_at) - CLOCK_SKEW_MS;
        const taken = new Set(assigned.values());
        const made = (await this.backend.listCards(this.projects.get(target))).filter(
          (c) => Date.parse(c.createdAt) >= since,
        );
        const found: string[] = [];
        const rest = action.cards.filter((wanted) => {
          const card = made.find(
            (c) =>
              !taken.has(c.id) && c.repo === wanted.repo && sameTitle(c.title) === sameTitle(wanted.title),
          );
          if (!card) return true;
          taken.add(card.id);
          assigned.set(wanted.id, card.id);
          found.push(`${card.id} (you sent ${wanted.id})`);
          return false;
        });
        if (found.length === 0) return null;
        if (rest.length === 0) return done(`Created ${found.length} card(s): ${found.join(", ")}`);
        this.noteForHead(
          batch.project,
          done(`Created ${found.length} card(s): ${found.join(", ")}`).done,
          batch.session_id ?? undefined,
        );
        return { rest: { ...action, cards: rest } };
      }
      case "keep_card":
        return this.digest.keptSince(this.ownProject(batch.project).slug, action.card, batch.created_at)
          ? done(`${action.card} is kept in the backlog`)
          : null;
      case "register_project":
        return this.projects.list().some((p) => p.slug === action.slug)
          ? done(`Project ${action.slug} adopted`)
          : null;
      case "cancel_card":
      case "close_card":
      case "retry_card":
      case "update_card":
      case "promote_card":
      case "reply_fang": {
        const project = this.ownProject(batch.project);
        const summary = describeAction(action);
        const audited = this.undoLog
          .list(project.slug)
          .some((e) => e.card === action.card && e.summary === summary && own(e));
        if (audited) return done(`${action.action} of ${action.card} is done`);
        if (action.action === "reply_fang") return null;
        const card = await this.findCard(project, action.card);
        return hasEffect(action, card)
          ? done(`${card.id} is ${card.status}: ${action.action} is done`)
          : null;
      }
      case "restart_heart":
      case "update_heart": {
        // The action audits itself before it restarts the heart, and the restart exits the process inside it (the
        // updater's inside updateNow), so its row stays 'running': the entry of this batch shows it ran, and the
        // heart that booted is the effect. Running it again would answer 'already current' (clearing the restart
        // announcement) or restart a second time.
        const summary = describeHeartAction(action);
        const audited = this.undoLog
          .list(batch.project ?? BOROS_SLUG)
          .some((e) => e.summary === summary && own(e));
        return audited ? { ...done(`${action.action} is done: the heart restarted`), quiet: true } : null;
      }
      default:
        return null;
    }
  }
}

/** The project whose undo log an action audits in; null for an action that does not audit. */
function auditProject(heart: Heart, batch: BatchRow, action: HeadAction): string | null {
  switch (action.action) {
    case "restart_heart":
    case "update_heart":
      return batch.project ?? BOROS_SLUG;
    case "cancel_card":
    case "close_card":
    case "retry_card":
    case "update_card":
    case "promote_card":
    case "reply_fang":
      return heart.ownProject(batch.project).slug;
    default:
      return null;
  }
}

/** The audit entry ids an action's row recorded when it began; null when it recorded none. */
function seenAtStart(result: string | null): Set<string> | null {
  if (!result) return null;
  try {
    const parsed: unknown = JSON.parse(result);
    const audit = (parsed as { audit?: unknown } | null)?.audit;
    return Array.isArray(audit) ? new Set(audit.filter((x): x is string => typeof x === "string")) : null;
  } catch {
    return null;
  }
}

/** Whether a card already shows what a card action does. */
function hasEffect(
  action: Extract<
    HeadAction,
    { action: "cancel_card" | "close_card" | "retry_card" | "update_card" | "promote_card" }
  >,
  card: Card,
): boolean {
  switch (action.action) {
    case "cancel_card":
      return card.status === "cancelled";
    case "close_card":
      return card.status === "done";
    case "retry_card":
      return card.status !== "blocked" && card.status !== "cancelled";
    case "promote_card":
      return card.status !== "backlog" && card.status !== "cancelled";
    case "update_card":
      return holdsChanges(card, action.changes);
  }
}
