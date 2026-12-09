import { BacklogLane, branchName, type Card, CardStatus, CardType } from "@boros/shared";
import { z } from "zod";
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

export const cardTools = [inspectCards, inspectCard];
