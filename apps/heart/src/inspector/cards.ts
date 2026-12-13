import {
  BacklogLane,
  branchName,
  type Card,
  CardStatus,
  type CardStory,
  CardType,
  EVENT_DATA,
} from "@boros/shared";
import { z } from "zod";
import { buildStory } from "../card-story/projection";
import type { Db } from "../db/database";
import { isoTime, projectsOf } from "./scope";
import { defineTool, type InspectorContext } from "./types";

const project = z
  .string()
  .max(80)
  .optional()
  .describe("The project's slug; a project's own session may leave it out.");

/** The card fields a listing shows: enough to choose which card to inspect next. */
function line(c: Card, updatedAt: string): string {
  const lane = c.backlog ? ` lane=${c.backlog}` : "";
  const critical = c.priorityCritical ? " critical" : "";
  return `${c.project}/${c.id} [${c.status}] ${c.type} risk=${c.risk}${lane}${critical} updated=${updatedAt} — ${c.title}`;
}

const inspectCards = defineTool({
  name: "inspect_cards",
  description:
    "List the cards boros knows (its local card cache), newest change last, filtered by status, backlog lane, type, priority or last change. Use it before guessing what a card's state is.",
  input: {
    project,
    status: CardStatus.optional(),
    lane: BacklogLane.optional().describe("Backlog lane."),
    type: CardType.optional(),
    priority: z.enum(["critical", "normal"]).optional(),
    updatedSince: z
      .string()
      .max(40)
      .optional()
      .describe("ISO time: only cards the cache changed since then."),
  },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const since = input.updatedSince === undefined ? null : isoTime(input.updatedSince);
    if (input.updatedSince !== undefined && since === null)
      return `"${input.updatedSince}" is not a time: give an ISO time such as 2026-12-01T00:00:00Z.`;
    const cards = ctx.cards.list(reach.project).filter(({ card: c, updatedAt }) => {
      if (input.status && c.status !== input.status) return false;
      if (input.lane && c.backlog !== input.lane) return false;
      if (input.type && c.type !== input.type) return false;
      if (input.priority && c.priorityCritical !== (input.priority === "critical")) return false;
      return since === null || updatedAt >= since;
    });
    if (cards.length === 0) return "No card matches.";
    return [`${cards.length} card(s):`, ...cards.map((c) => line(c.card, c.updatedAt))].join("\n");
  },
});

const SavedPullRequest = z.object({ number: z.number(), url: z.string(), branch: z.string() });

/** What the heart's own records say about a card's work, beside the card itself. */
function runState(ctx: InspectorContext, c: Card): Record<string, unknown> {
  const lease = ctx.db.get<{ scopes: string; started_at: string }>(
    "SELECT scopes, started_at FROM leases WHERE project = ? AND card_id = ?",
    c.project,
    c.id,
  );
  const pr = ctx.db.kvGet(`pr:${c.project}/${c.id}`);
  let pullRequest: unknown = null;
  if (pr) {
    try {
      const parsed = SavedPullRequest.safeParse(JSON.parse(pr));
      pullRequest = parsed.success ? parsed.data : "unreadable record";
    } catch {
      pullRequest = "unreadable record";
    }
  }
  const fangs = ctx.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sessions WHERE project = ? AND card_id = ? AND kind = 'fang'",
    c.project,
    c.id,
  );
  const recovery = ctx.db.get<{ cause: string; attempts: string; reason: string; due_at: string | null }>(
    "SELECT cause, attempts, reason, due_at FROM card_recovery WHERE project = ? AND card_id = ?",
    c.project,
    c.id,
  );
  return {
    lease: lease ? { scopes: lease.scopes, since: lease.started_at } : null,
    branch: ctx.db.kvGet(`branch:${c.project}/${c.id}`) || branchName(c),
    pullRequest,
    attempts: fangs?.n ?? 0,
    recovery: recovery
      ? {
          cause: recovery.cause,
          retries: recovery.attempts,
          reason: recovery.reason,
          nextRetry: recovery.due_at,
        }
      : null,
  };
}

const inspectCard = defineTool({
  name: "inspect_card",
  description:
    "Show one card in full: status, write scope, dependencies, contracts, acceptance, its lease, branch, pull request and how many fang sessions (attempts) it had.",
  input: { id: z.string().max(40).describe("The card id, e.g. HEART-12."), project },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const found = ctx.cards.list(reach.project).filter((c) => c.card.id === input.id);
    const [first] = found;
    if (!first)
      return `No card ${input.id}${reach.project ? ` in project ${reach.project}` : ""} in boros's card cache.`;
    if (found.length > 1)
      return `Card ${input.id} exists in several projects (${found.map((c) => c.card.project).join(", ")}): name the project.`;
    const c = first.card;
    return JSON.stringify(
      {
        ...c,
        contracts: { consumes: c.consumes, produces: c.produces },
        updatedAt: first.updatedAt,
        ...runState(ctx, c),
      },
      null,
      2,
    );
  },
});

/**
 * The cause of each status change, in the order the story lists them: the actor of its event in the log. The story
 * keeps no actor, and it drops an event whose data does not parse, so the same rows are filtered the same way.
 */
function statusCauses(ctx: InspectorContext, project: string, card: string): string[] {
  const ids = [
    card,
    ...ctx.db
      .all<{ alias: string }>("SELECT alias FROM card_aliases WHERE project = ? AND id = ?", project, card)
      .map((r) => r.alias),
  ];
  return ctx.db
    .all<{ actor: string; data: string }>(
      `SELECT actor, data FROM events WHERE project = ? AND card IN (${ids.map(() => "?").join(", ")})
       AND kind = 'card.status_changed' ORDER BY seq`,
      project,
      ...ids,
    )
    .flatMap((row) =>
      EVENT_DATA["card.status_changed"].safeParse(JSON.parse(row.data)).success ? [row.actor] : [],
    );
}

const dash = (v: string | number | null | undefined): string =>
  v === null || v === undefined ? "-" : String(v);

/** A card's story as text, every reason and finding in full: paging and masking are the registry's. */
function storyText(story: CardStory, causes: string[]): string {
  const out: string[] = [`History of card ${story.project}/${story.card} (events up to seq ${story.seq}).`];
  out.push("", `Attempts (${story.attempts.length}, newest first):`);
  for (const [i, a] of story.attempts.entries())
    out.push(
      `#${story.attempts.length - i} ${a.outcome} started=${a.startedAt} ended=${dash(a.endedAt)} sessions=${a.sessions.join(",") || "-"}`,
      `  reason: ${dash(a.reason)}`,
    );
  out.push("", `Phases (${story.phases.length}, oldest first):`);
  for (const p of story.phases) {
    const t = p.tokens;
    out.push(
      `attempt ${p.attempt} ${p.status} (${p.kind}) start=${p.start} end=${dash(p.end)} durationMs=${p.durationMs} runtime=${dash(p.runtime)} model=${dash(p.model)} tokens=in ${t.input}/out ${t.output}/cacheRead ${t.cacheRead}/cacheWrite ${t.cacheWrite} costUsd=${dash(p.costUsd)}${p.backfilled ? " backfilled" : ""}`,
    );
  }
  out.push("", `Status changes (${story.statusChanges.length}):`);
  for (const [i, c] of story.statusChanges.entries())
    out.push(`${c.at} ${dash(c.from)} -> ${c.to} cause=${causes[i] ?? "unknown"}`);
  out.push("", `Stops and block reasons (${story.stops.length}):`);
  for (const s of story.stops)
    out.push(
      `${s.stoppedAt} cause=${s.cause} attempt=${s.attempt} plan=${s.plan} due=${dash(s.dueAt)} ended=${dash(s.ended)} endedAt=${dash(s.endedAt)} resumedAt=${dash(s.resumedAt)}${s.planNote ? ` note: ${s.planNote}` : ""}`,
      `  reason: ${s.reason}`,
    );
  out.push("", `Review findings (${story.reviewFindings.length}):`);
  for (const f of story.reviewFindings) {
    out.push(
      `PR #${f.pr} F${f.id} [${f.state}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "-"} rounds ${f.openedRound}-${f.updatedRound}${f.rule ? ` rule=${f.rule}` : ""}`,
      `  summary: ${f.summary}`,
    );
    if (f.evidence) out.push(`  evidence: ${f.evidence}`);
    if (f.why) out.push(`  disputed because: ${f.why}`);
  }
  const m = story.merge;
  out.push(
    "",
    m
      ? `Merge: pr=${dash(m.pr)} at=${m.mergedAt} conflict=${m.conflict}${m.conflictFiles.length ? ` (${m.conflictFiles.join(", ")})` : ""} runs=${dash(m.runs)} rebases=${dash(m.rebases)}`
      : "Merge: not merged.",
  );
  out.push("", `Follow-ups created (${story.followUps.length}):`);
  for (const f of story.followUps) out.push(`${f.kind} ${f.ref} [${dash(f.status)}] ${dash(f.title)}`);
  return out.join("\n");
}

const inspectCardHistory = defineTool({
  name: "inspect_card_history",
  description:
    "A card's whole history from the event log: every attempt with outcome and reason, every phase with times, runtime, model, tokens and cost, every status change, review verdicts and findings in full, block reasons in full, the merge and the follow-up cards it created. Long answers are paged.",
  input: { id: z.string().max(40).describe("The card id, e.g. HEART-12."), project },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const found = ctx.cards.list(reach.project).filter((c) => c.card.id === input.id);
    const projects = [...new Set(found.map((c) => c.card.project))];
    if (projects.length > 1)
      return `Card ${input.id} exists in several projects (${projects.join(", ")}): name the project.`;
    // A card's events outlive its cache row, so a named project is enough.
    const slug = projects[0] ?? reach.project;
    if (slug === null)
      return `No card ${input.id} in boros's card cache: name its project to read its events.`;
    // The story builder only reads (get and all), which ReadDb has.
    const story = buildStory(ctx.db as Db, slug, input.id, ctx.now(), 0);
    const empty =
      story.attempts.length + story.phases.length + story.statusChanges.length + story.stops.length === 0 &&
      story.reviewFindings.length === 0;
    if (empty && found.length === 0) return `No history for card ${input.id} in project ${slug}.`;
    return storyText(story, statusCauses(ctx, slug, input.id));
  },
});

export const cardTools = [inspectCards, inspectCard, inspectCardHistory];
