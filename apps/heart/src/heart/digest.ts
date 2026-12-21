import {
  BOROS_SLUG,
  type Card,
  type Incident,
  isSingleRepo,
  type LoggedEvent,
  type MemoryItem,
  type SloReportView,
  type UndoEntry,
} from "@boros/shared";
import type { Db } from "../db/database";
import { type DigestSources, type DigestView, RELEASE_REF } from "../digest/digest";
import { windowText } from "../feast/usage";
import type { Heart } from "../heart";
import { titleOf } from "../incidents/follow-up";
import { criticalPath } from "../loops/critical-path";
import { groomingActions } from "../loops/grooming";
import { type MemoryAction, memoryStore, runMemoryAction } from "../memory/actions";
import { incidentInDigest } from "../notifications/route";
import { blockedWhy, digestWhy } from "../pipeline/recovery";
import { reviewRoundsOf } from "../pipeline/runner/reviewing";
import { NO_TOKENS, type RunFacts, runSummaryLine } from "../runs/summary";
import { unproducedContracts, unproducedReason } from "../scheduler/preflight";
import { longTermHolds, longTermReason } from "../scheduler/promotion";
import { blockers, frozenContracts } from "../scheduler/select";
import type { SweepItem } from "../sweep/ledger";
import { digestSweep } from "../sweep/metrics";
import { itemRef } from "../sweep/outcome";
import { INCIDENT_NOTIFY_SINCE, TOLD_ELSEWHERE } from "./incidents";
import { registerHeartModule } from "./registry";
import { DIGEST_STUCK, HEART_CARD, isHeartCard } from "./support";

/** The event log consumer that puts non-critical incidents in the digest (boros#1237). */
export const INCIDENT_DIGEST_CONSUMER = "incident-digest";

type IncidentChanged = Extract<LoggedEvent, { kind: "incident.changed" }>;

/**
 * Detectors whose producer writes the digest's notes of the problem itself (boros#1237): a project's circuit breaker
 * records each of its states (opened, half-open, closed) as a note (safety/safety.ts), so its incident adds none.
 */
export const NOTED_ELSEWHERE: ReadonlySet<string> = new Set(["breakers"]);

/** The digest the user audits and the summaries of eat and lick all runs. */
export class HeartDigest {
  /** Every memory item: the global ones and each project's, with the files that could not be read. */
  memoryList(this: Heart): {
    global: MemoryItem[];
    projects: Array<{ project: string; items: MemoryItem[] }>;
    problems: Array<{ file: string; reason: string }>;
  } {
    const store = memoryStore(this);
    const global = store.list("global");
    const projects = store.projects().map((project) => ({ project, ...store.list({ project }) }));
    return {
      global: global.items,
      projects: projects.map((p) => ({ project: p.project, items: p.items })),
      problems: [...global.problems, ...projects.flatMap((p) => p.problems)],
    };
  }

  /**
   * Create or replace a memory item for the UI, the CLI or the daily review (`origin` names the source: the app, the
   * CLI, or the user message a review proposal came from). Audited, so the digest lists it and offers an undo.
   * Throws when the scope or the item is invalid.
   */
  memoryPut(
    this: Heart,
    scope: string,
    input: { name: string; description: string; type: MemoryItem["type"]; body: string },
    origin: string,
  ): string {
    const { chatProject, memScope } = parseMemoryScope(scope);
    const exists = memoryStore(this)
      .list(chatProject ? { project: chatProject } : "global")
      .items.some((i) => i.name === input.name);
    const action: MemoryAction = exists
      ? { action: "update", ...input, scope: memScope }
      : { action: "remember", ...input, scope: memScope };
    return runMemoryAction(this, chatProject, action, origin);
  }

  /** Remove a memory item for the UI or the CLI; audited and undoable like a head's forget. */
  memoryDelete(this: Heart, scope: string, name: string, origin: string): string {
    const { chatProject, memScope } = parseMemoryScope(scope);
    return runMemoryAction(this, chatProject, { action: "forget", name, scope: memScope }, origin);
  }

  /** An item the daily review proposes: saved with the message it came from as its source, and listed in the digest. */
  proposeMemory(
    this: Heart,
    scope: string,
    input: { name: string; description: string; type: MemoryItem["type"]; body: string },
    sourceMessage: string,
  ): string {
    return this.memoryPut(scope, input, `review of ${sourceMessage}`);
  }

  /** A project's digest as it stands; `opened` counts it as opened by the user. */
  async digestOf(this: Heart, projectSlug: string, opened = false): Promise<DigestView> {
    const project = this.projects.get(projectSlug);
    if (opened) this.digest.open(project.slug);
    return this.digest.view(project.slug);
  }

  /**
   * Act on an item of a project's digest: accept or swap its decision, undo its action, or only acknowledge it.
   * Every verb also acknowledges the item. Resolves with what changed, in one line.
   */
  async digestAct(
    this: Heart,
    projectSlug: string,
    itemId: number,
    verb: "accept" | "swap" | "undo" | "acknowledge",
    option?: string,
  ): Promise<string> {
    const project = this.projects.get(projectSlug);
    await this.digest.sync(project.slug);
    const item = this.digest.item(itemId);
    if (!item || item.project !== project.slug || !item.open)
      throw new Error(`#${itemId} is not an open item of ${project.slug}'s digest`);
    let reply: string;
    switch (verb) {
      case "accept": {
        if (item.kind !== "decision") throw new Error(`#${itemId} is not a decision`);
        const d = this.decisions.accept(item.ref);
        this.digest.recordAudit(project.slug, d.id, "accepted");
        reply = `${d.id} accepted: ${d.choice}`;
        break;
      }
      case "swap": {
        if (item.kind !== "decision") throw new Error(`#${itemId} is not a decision`);
        const r = await this.decisions.swap(item.ref, option);
        this.digest.recordAudit(project.slug, r.old.id, "swapped");
        reply = `${r.old.id} swapped for ${r.replacement.id}: ${r.replacement.choice}. Backlog card ${r.card.id} implements it.`;
        break;
      }
      case "undo": {
        if (item.kind !== "action") throw new Error(`#${itemId} is not an action`);
        // A promotion of boros's own release to stable (HEART-110): the stable tag goes away.
        if (item.ref.startsWith(RELEASE_REF)) {
          reply = await this.undoRelease(item.ref);
          break;
        }
        const entry = await this.undo(item.ref);
        reply = `${entry.id} undone: ${entry.undoNote ?? ""}`;
        break;
      }
      case "acknowledge":
        reply = `#${itemId} acknowledged.`;
        break;
    }
    if (this.digest.item(itemId)?.open) this.digest.acknowledge(project.slug, [itemId]);
    this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
    return reply;
  }

  /**
   * Accept the decisions of several open digest items at once (HEART-147): each is accepted in the ledger, audited as
   * accepted and its item acknowledged. Any id that is not an open decision item of the project fails the whole
   * request, naming those ids, before anything changes. Resolves with the decisions accepted.
   */
  async acceptDigest(this: Heart, projectSlug: string, items: number[]): Promise<string[]> {
    const project = this.projects.get(projectSlug);
    await this.digest.sync(project.slug);
    const { found, unknown } = this.digest.openDecisions(project.slug, items);
    if (unknown.length > 0)
      throw new Error(
        `not open decision items of ${project.slug}'s digest: ${unknown.map((id) => `#${id}`).join(", ")}`,
      );
    const accepted: string[] = [];
    for (const { id, ref } of found) {
      const d = this.decisions.accept(ref);
      this.digest.recordAudit(project.slug, d.id, "accepted");
      this.digest.acknowledge(project.slug, [id]);
      accepted.push(d.id);
    }
    this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
    return accepted;
  }

  /** Acknowledge items of a project's digest, one by one, or every open one. */
  acknowledgeDigest(this: Heart, projectSlug: string, items: number[] | "all"): number[] {
    const project = this.projects.get(projectSlug);
    const done = this.digest.acknowledge(project.slug, items);
    this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
    return done;
  }

  /**
   * The user promotes an open item of the sweep ledger to a card of its own (HEART-126): a FIX card is created, the
   * item ends as promoted, and the undo log records it. Resolves with what changed, in one line.
   */
  async promoteSweepItem(this: Heart, projectSlug: string, itemId: number): Promise<string> {
    const project = this.projects.get(projectSlug);
    const item = this.openSweepItem(project.slug, itemId);
    const finder = await this.findCard(project, item.card).catch(() => null);
    const card = await this.sweeps.promote(project, finder, item, "promoted from the digest by the user");
    const entry = this.audit(
      project.slug,
      card,
      "promote_sweep_item",
      `Promote ${itemRef(item.id)} to ${card}: ${item.title} (${item.path})`,
      null,
    );
    this.sweep.linkUndo(entry.id, project.slug, item.id);
    return `${itemRef(item.id)} is now ${card} (${entry.id} undoes it).`;
  }

  /**
   * The user drops an open item of the sweep ledger (HEART-126): it ends as obsolete with their reason, and the undo
   * log records it. Resolves with what changed, in one line.
   */
  dropSweepItem(this: Heart, projectSlug: string, itemId: number, reason: string): string {
    const project = this.projects.get(projectSlug);
    const item = this.openSweepItem(project.slug, itemId);
    const why = reason.replace(/\s+/g, " ").trim();
    if (!why) throw new Error(`dropping ${itemRef(item.id)} needs a reason`);
    this.sweep.close(project.slug, item.id, "obsolete", `dropped by the user: ${why}`);
    const entry = this.audit(
      project.slug,
      item.card,
      "drop_sweep_item",
      `Drop ${itemRef(item.id)}: ${item.title} (${item.path}): ${why}`,
      null,
    );
    this.sweep.linkUndo(entry.id, project.slug, item.id);
    return `${itemRef(item.id)} dropped as obsolete (${entry.id} undoes it).`;
  }

  /** The undo of a sweep item's promote or drop: the item goes back to the ledger. Resolves with what it did. */
  reopenSweepItem(this: Heart, entry: UndoEntry): string {
    const item = this.sweep.ofUndo(entry.id);
    if (!item) throw new Error(`${entry.id} names no sweep item`);
    const ended = entry.action === "drop_sweep_item" ? "obsolete" : "promoted";
    if (item.status !== ended)
      throw new Error(`${itemRef(item.id)} is ${item.status}, not ${ended}: ${entry.id} cannot be undone`);
    this.sweep.reopen(item.project, item.id, `the user undid ${entry.id}`);
    return `${itemRef(item.id)} is back in the sweep ledger.`;
  }

  /** An open item of a project's sweep ledger, or an error saying why it cannot be acted on. */
  openSweepItem(this: Heart, project: string, itemId: number): SweepItem {
    const item = this.sweep.get(project, itemId);
    if (!item) throw new Error(`${itemRef(itemId)} is not an item of ${project}'s sweep ledger`);
    if (item.status !== "open")
      throw new Error(`${itemRef(itemId)} is ${item.status}: only an open item can be promoted or dropped`);
    return item;
  }

  /**
   * An incident change in the digest (boros#1237): a non-critical incident never pushes, so its project's digest
   * carries it, one note per incident with its summary and count, brought up to date by each change. A critical one
   * was pushed already and stays out. Like the notifications, changes made before they began on this database
   * (ADR 0096), incidents told elsewhere (`TOLD_ELSEWHERE`) and those whose producer notes them in the digest itself
   * (`NOTED_ELSEWHERE`) are passed over. Idempotent: a change delivered again
   * writes the same note.
   */
  digestIncidentChange(this: Heart, event: IncidentChanged): void {
    const since = this.d.db.kvGet(INCIDENT_NOTIFY_SINCE);
    if (since !== null && event.at < since) return;
    const { data } = event;
    if (!incidentInDigest(data.severity)) return;
    const incident = this.incidents.get(data.incident);
    if (!incident || TOLD_ELSEWHERE.has(incident.detector) || NOTED_ELSEWHERE.has(incident.detector)) return;
    const project = incident.project === "" ? BOROS_SLUG : incident.project;
    this.digest.recordIncident(project, {
      id: incident.id,
      card: incident.card,
      ...incidentDigestNote(incident, data),
    });
    this.hub.publish({ type: "digest.updated", project }, project);
  }

  /** What a project's digest is built from: the ledger, the undo log, the cards' cache, the scheduler and quota. */
  async digestSources(this: Heart, projectSlug: string): Promise<DigestSources> {
    const decisions = this.decisions
      .list(projectSlug)
      .filter((x) => x.status === "provisional" && !x.supersededBy);
    const actions = this.undoLog.list(projectSlug, true);
    const cards = this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", projectSlug)
      .map((r) => JSON.parse(r.json) as Card);
    const stuck: DigestSources["stuck"] = [];
    for (const card of cards.filter((c) => DIGEST_STUCK.includes(c.status))) {
      const recovery = card.status === "blocked" ? this.recovery.get(projectSlug, card.id) : null;
      // A card waiting for its automatic retry does not wait for the user.
      if (recovery?.dueAt) continue;
      if (recovery) {
        stuck.push({ card, why: digestWhy(recovery).replace(/\s+/g, " ").slice(0, 300) });
        continue;
      }
      const details = await this.status.details(projectSlug, card.id).catch(() => null);
      const why =
        card.status === "awaiting_approval"
          ? "waiting for your Face ID to merge"
          : (details?.question ?? details?.error ?? "no reason recorded");
      stuck.push({ card, why: why.replace(/\s+/g, " ").slice(0, 300) });
    }
    const byId = new Map(cards.map((c) => [c.id, c]));
    // lick all interviews that gave up after their retries (FIX-25).
    for (const { card: id, why } of this.interviews.gaveUp(projectSlug)) {
      const card = byId.get(id);
      if (card) stuck.push({ card, why: `lick all gave up its interview: ${why}` });
    }
    // Near-term pulls waiting for the user's answer, or failed after their retries (boros#1558).
    for (const { card: id, why } of this.pullsStuck(projectSlug)) {
      const card = byId.get(id);
      if (card) stuck.push({ card, why: why.replace(/\s+/g, " ").slice(0, 300) });
    }
    const frozen = frozenContracts(cards);
    const unproduced = unproducedContracts(cards);
    const eat = this.economy.eatState(projectSlug);
    // A Ready card a long-term backlog card holds waits for the user, not for a slot (ADR 0109): one line, naming it.
    const parked = new Map(longTermHolds(cards).map((h) => [h.card, h]));
    const idle = cards
      .filter(
        (c) => c.status === "ready" && !HEART_CARD.test(c.id) && !this.running.has(`${projectSlug}/${c.id}`),
      )
      .map((c) => {
        const missing = unproduced.get(c.id);
        const hold = parked.get(c.id);
        // Both can hold one card: one line says both, so the long-term card is named whatever else is missing.
        if (missing)
          return `${c.id} is skipped: ${unproducedReason(missing)}${hold ? `. ${longTermReason(hold)}` : ""}`;
        if (hold) return longTermReason(hold);
        const waits = blockers(c, byId, frozen);
        if (waits.length > 0) return `${c.id} waits for ${waits.join(", ")}`;
        if (eat.state !== "eating")
          return `${c.id}: ${projectSlug} is not eating${eat.reason ? ` (${eat.reason})` : ""}`;
        if (this.diskLow) return `${c.id}: no new card starts while the ${this.diskLow}`;
        const scope = this.scopeWaits.reason(projectSlug, c.id);
        if (scope) return `${c.id} waits for a write scope: ${scope}`;
        return `${c.id}: no free agent or quota`;
      });
    const quota = this.usage
      .all()
      .map((u) => `${u.runtime} session ${windowText(u.session)}, weekly ${windowText(u.weekly)}`);
    // What the week's merged cards cost by review rounds, and the share of upkeep and rescue (boros#1703, ADR 0115).
    const until = this.now();
    const since = new Date(until.getTime() - SPEND_WINDOW_MS).toISOString();
    const spend = spendLine(this.d.db, projectSlug, {
      since,
      until: until.toISOString(),
      merged: this.digest.mergedBetween(projectSlug, since, until.toISOString()).map((m) => m.card),
      upkeep: (id) => {
        const card = byId.get(id);
        return card?.version === "lessons" || this.sweeps.areaOfCard(projectSlug, id) !== null;
      },
    });
    // The digest has no disk section: its last line (quota) carries the footprint too.
    // Flaky tests in quarantine (FIX-139): each one a note until it leaves quarantine.
    const quarantine = this.runner.ci.quarantined(projectSlug, this.now());
    const sweep = digestSweep(this.d.db, this.sweep, projectSlug, this.now());
    const singleRepo = isSingleRepo(this.projects.get(projectSlug));
    // boros's SLOs (boros#1200) measure boros itself: only its own project's digest shows them.
    const slo = projectSlug === BOROS_SLUG ? await this.sloReport() : null;
    // The critical path from the scheduler's own inputs (the error budget, the merge queue), so it shows its order.
    const scheduling = this.schedulingInput(cards);
    const grooming = {
      actions: groomingActions(this.d.db, projectSlug, actions),
      criticalPath: criticalPath(cards, {
        ...(scheduling.budget ? { budget: scheduling.budget } : {}),
        ...(scheduling.queued ? { queued: scheduling.queued } : {}),
        ranked: (c) => !isHeartCard(c),
      }),
    };
    return {
      decisions,
      actions,
      stuck,
      idle,
      quota: [...quota, ...(spend ? [spend] : []), this.diskStatus()],
      quarantine,
      sweep,
      singleRepo,
      ...(slo ? { slo } : {}),
      grooming,
    };
  }

  /**
   * boros's SLO report (boros#1200): the error budget's last one (boros#1199), or the first one computed when there is
   * none yet; null when it cannot be computed.
   */
  async sloReport(this: Heart): Promise<SloReportView | null> {
    const last = this.errorBudget.current();
    if (last) return last;
    await this.errorBudget.settled();
    return this.errorBudget.current();
  }

  /**
   * A run ended: freeze its summary and send the notification that opens it (UI-35). Deferred, since the queue and
   * the economy call in from inside database transactions; a run that was never recorded (started before an
   * upgrade) gets the plain notification.
   */
  runEnded(this: Heart, project: string, kind: "eat" | "lick_all"): void {
    const title = kind === "eat" ? `Eat finished for ${project}` : `lick all finished for ${project}`;
    const event = kind === "eat" ? "eat.finished" : "lick.finished";
    void Promise.resolve()
      .then(() => this.runs.end(project, kind))
      .then((summary) => {
        if (summary) this.notify(event, title, runSummaryLine(summary), `/p/${project}/runs/${summary.id}`);
        else
          this.notify(
            event,
            title,
            kind === "eat" ? "No more ready cards" : "Its interviews ended",
            `/p/${project}`,
          );
      })
      .catch((e: unknown) => {
        this.problem(e, `run summary of ${project}`);
        this.notify(event, title, "Its summary could not be built: see the digest", `/p/${project}`);
      });
  }

  /** What a run summary is built from: the project now, and the merges, sessions and tokens of its window. */
  async runFacts(this: Heart, project: string, window: { since: string; until: string }): Promise<RunFacts> {
    const sources = await this.digestSources(project);
    const cards = this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", project)
      .map((r) => JSON.parse(r.json) as Card);
    const why: Record<string, string> = {};
    for (const s of sources.stuck) why[s.card.id] ??= s.why;
    // The digest leaves out a card waiting for its automatic retry; the run summary still says why it stopped.
    for (const c of cards.filter((x) => x.status === "blocked" && !why[x.id])) {
      const recovery = this.recovery.get(project, c.id);
      if (recovery) why[c.id] = blockedWhy(recovery).replace(/\s+/g, " ").slice(0, 300);
    }
    // A card ran when a fang or a reviewer worked on it during the run.
    const ran = this.d.db.all<{ card_id: string }>(
      `SELECT DISTINCT card_id FROM sessions WHERE project = ? AND card_id IS NOT NULL AND kind IN ('fang', 'chew')
         AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`,
      project,
      window.until,
      window.since,
    );
    const t = this.d.db.get<{
      input: number;
      output: number;
      cache_read: number;
      cache_write: number;
      cost: number | null;
    }>(
      `SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
         COALESCE(SUM(cache_read_input_tokens), 0) AS cache_read,
         COALESCE(SUM(cache_creation_input_tokens), 0) AS cache_write, SUM(cost_usd) AS cost
       FROM llm_calls WHERE project = ? AND at >= ? AND at <= ?`,
      project,
      window.since,
      window.until,
    );
    const tokens = t
      ? {
          input: t.input,
          output: t.output,
          cacheRead: t.cache_read,
          cacheWrite: t.cache_write,
          total: t.input + t.output + t.cache_read + t.cache_write,
          costUsd: t.cost,
        }
      : NO_TOKENS;
    return {
      cards,
      decisions: this.decisions.list(project),
      merged: this.digest.mergedBetween(project, window.since, window.until),
      ran: ran.map((c) => c.card_id),
      why,
      tokens,
      idle: sources.idle,
    };
  }
}

/** The window of the digest's spend line: a week. */
export const SPEND_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** Tokens of an llm_calls row: every kind of input and the output. */
const ROW_TOKENS = "input_tokens + output_tokens + cache_read_input_tokens + cache_creation_input_tokens";

/** A token count in a few characters: 950, 12k, 3.4M. */
function tokensText(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(Math.round(n));
}

const share = (part: number, whole: number): string => `${whole > 0 ? Math.round((100 * part) / whole) : 0}%`;

/**
 * The digest's spend line (boros#1703, ADR 0115): what each card merged in the window cost (its tokens over every run,
 * and dollars when the runtime prices them), grouped by the review rounds it took, and the share of the window's
 * tokens spent on upkeep (lessons and sweep cards, `upkeep`) and on rescue sessions. Null when the window spent
 * nothing and merged nothing.
 */
export function spendLine(
  db: Db,
  project: string,
  w: { since: string; until: string; merged: readonly string[]; upkeep: (card: string) => boolean },
): string | null {
  const perCard = db.all<{ card_id: string; tokens: number; usd: number | null }>(
    `SELECT card_id, SUM(${ROW_TOKENS}) AS tokens, SUM(cost_usd) AS usd FROM llm_calls
     WHERE project = ? AND card_id IN (SELECT value FROM json_each(?)) GROUP BY card_id`,
    project,
    JSON.stringify(w.merged),
  );
  const window = db.all<{ card_id: string | null; tokens: number }>(
    `SELECT card_id, SUM(${ROW_TOKENS}) AS tokens FROM llm_calls WHERE project = ? AND at >= ? AND at <= ?
     GROUP BY card_id`,
    project,
    w.since,
    w.until,
  );
  const rescue =
    db.get<{ tokens: number | null }>(
      `SELECT SUM(l.input_tokens + l.output_tokens + l.cache_read_input_tokens + l.cache_creation_input_tokens) AS tokens
       FROM llm_calls l JOIN sessions s ON s.id = l.session_id
       WHERE l.project = ? AND l.at >= ? AND l.at <= ? AND s.role = 'rescue'`,
      project,
      w.since,
      w.until,
    )?.tokens ?? 0;
  const total = window.reduce((sum, r) => sum + r.tokens, 0);
  if (total === 0 && w.merged.length === 0) return null;
  const upkeep = window.reduce(
    (sum, r) => sum + (r.card_id !== null && w.upkeep(r.card_id) ? r.tokens : 0),
    0,
  );
  const cost = new Map(perCard.map((r) => [r.card_id, r]));
  const groups = new Map<number, { cards: number; tokens: number; usd: number | null }>();
  for (const card of w.merged) {
    const rounds = reviewRoundsOf(db, project, card);
    const c = cost.get(card);
    const g = groups.get(rounds) ?? { cards: 0, tokens: 0, usd: null };
    groups.set(rounds, {
      cards: g.cards + 1,
      tokens: g.tokens + (c?.tokens ?? 0),
      usd: c?.usd == null ? g.usd : (g.usd ?? 0) + c.usd,
    });
  }
  const byRounds = [...groups]
    .sort(([a], [b]) => a - b)
    .map(
      ([rounds, g]) =>
        `${rounds} review round${rounds === 1 ? "" : "s"} ${g.cards} card${g.cards === 1 ? "" : "s"}, ${tokensText(g.tokens / g.cards)} tokens${g.usd === null ? "" : ` ($${(g.usd / g.cards).toFixed(2)})`} each`,
    );
  return [
    `Spend of the last 7 days: ${tokensText(total)} tokens`,
    `merged cards by review rounds: ${byRounds.length > 0 ? byRounds.join(", ") : "none"}`,
    `upkeep (lessons and sweep) ${share(upkeep, total)}`,
    `rescue ${share(rescue, total)}`,
  ].join("; ");
}

/** `global` or `project:<slug>` into the project a memory action runs for and the scope it names. */
function parseMemoryScope(scope: string): { chatProject: string | null; memScope: "global" | "project" } {
  if (scope === "global") return { chatProject: null, memScope: "global" };
  const m = /^project:([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(scope);
  if (!m?.[1]) throw new Error(`invalid memory scope ${scope}: use global or project:<slug>`);
  return { chatProject: m[1], memScope: "project" };
}

/**
 * Registered when the heart is built, like the incident notifications (ADR 0096): it reads every retained event and
 * notes only the changes made since those notifications began on the database.
 */
registerHeartModule(HeartDigest, {
  init: (heart) =>
    heart.eventConsumers.register(INCIDENT_DIGEST_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.digestIncidentChange(event) : undefined,
    ),
});

/** The digest note of an incident change: its severity, state and name, then the incident's summary and count. */
export function incidentDigestNote(
  incident: Incident,
  change: IncidentChanged["data"],
): { title: string; detail: string } {
  const state = change.from === change.to ? `${change.to}, worse` : change.to;
  const times = `${incident.count} occurrence${incident.count === 1 ? "" : "s"}`;
  return {
    title: `Incident (${change.severity}, ${state}): ${titleOf(incident)}`,
    detail: `${incident.summary.slice(0, 300)} (${times})`,
  };
}
