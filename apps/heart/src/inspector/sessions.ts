import { z } from "zod";
import { prefixByRole, prefixLines } from "../sessions/prompt-size";
import { canSee, projectsOf } from "./scope";
import { defineTool } from "./types";

const inspectSessionMessages = defineTool({
  name: "inspect_session_messages",
  description:
    "Read one session's messages in order (user, assistant, system notes and tool calls with their input summary), optionally only those containing a text. Use it to see what a fang, reviewer, judge or chat actually did or said.",
  input: {
    sessionId: z.string().max(80),
    contains: z
      .string()
      .max(200)
      .optional()
      .describe("Only messages containing this text (case-insensitive)."),
  },
  run(ctx, input) {
    const info = ctx.sessions.get(input.sessionId);
    if (!info || !canSee(ctx, info.project))
      return `No session ${input.sessionId} that this session can read.`;
    const needle = input.contains?.toLowerCase();
    const messages = ctx.sessions
      .messages(input.sessionId)
      .filter((m) => needle === undefined || m.text.toLowerCase().includes(needle));
    const header = `Session ${info.id} (${info.kind}, ${info.state}${info.cardId ? `, card ${info.cardId}` : ""}): ${messages.length} message(s)${needle === undefined ? "" : ` containing "${input.contains}"`}.`;
    return [
      header,
      ...messages.map((m) => {
        if (m.role !== "tool") return `[${m.at}] ${m.role}: ${m.text}`;
        const space = m.text.indexOf(" ");
        const name = space < 0 ? m.text : m.text.slice(0, space);
        const summary = space < 0 ? "" : m.text.slice(space + 1);
        return `[${m.at}] tool ${name}: ${summary}`;
      }),
    ].join("\n");
  },
});

interface CardSessionRow {
  id: string;
  project: string | null;
  kind: string;
  runtime: string;
  tier: string;
  state: string;
  started_at: string;
  ended_at: string | null;
  cost_usd: number;
}

const inspectCardSessions = defineTool({
  name: "inspect_card_sessions",
  description:
    "List a card's sessions (fangs, reviewers, judge, rescue and its interview chats), oldest first, with kind, runtime, model, state, start, end and tokens. Pass a session id to inspect_session_messages to read one.",
  input: {
    cardId: z.string().max(40),
    project: z
      .string()
      .max(80)
      .optional()
      .describe("The project's slug; a project's own session may leave it out."),
  },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const rows = ctx.db.all<CardSessionRow>(
      `SELECT id, project, kind, runtime, tier, state, started_at, ended_at, cost_usd FROM sessions
       WHERE (card_id = ? OR id IN (SELECT session_id FROM head_chats WHERE card_id = ?))
         AND (? IS NULL OR project = ?)
       ORDER BY started_at, rowid`,
      input.cardId,
      input.cardId,
      reach.project,
      reach.project,
    );
    if (rows.length === 0) return `No session for card ${input.cardId}.`;
    return [
      `${rows.length} session(s) of card ${input.cardId}:`,
      ...rows.map((r) => {
        const runs = ctx.db.get<{ tokens: number | null; model: string | null }>(
          "SELECT SUM(input_tokens + output_tokens) AS tokens, MAX(model) AS model FROM runs WHERE session_id = ?",
          r.id,
        );
        const model = ctx.sessions.route(r.id)?.model ?? runs?.model ?? `${r.tier} tier`;
        return `${r.id} kind=${r.kind} runtime=${r.runtime} model=${model} state=${r.state} started=${r.started_at} ended=${r.ended_at ?? "-"} tokens=${runs?.tokens ?? 0} cost=$${r.cost_usd.toFixed(2)}`;
      }),
    ].join("\n");
  },
});

const inspectPromptSizes = defineTool({
  name: "inspect_prompt_sizes",
  description:
    "Show each role's average fixed prompt prefix over the last days (approximate tokens of what boros controls: its instruction pieces, the project's rule files, skill listings, inspector tools), the first call's real input tokens, and the heaviest parts.",
  input: {
    project: z
      .string()
      .max(80)
      .optional()
      .describe("The project's slug; a project's own session may leave it out."),
    days: z.number().int().min(1).max(90).optional().describe("How many days back (default 7)."),
  },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const days = input.days ?? 7;
    const since = new Date(ctx.now().getTime() - days * 86_400_000);
    const roles = prefixByRole(ctx.db, since, reach.project);
    if (roles.length === 0) return `No session measured in the last ${days} day(s).`;
    return [`Fixed prompt by role, last ${days} day(s):`, ...prefixLines(roles)].join("\n");
  },
});

export const sessionTools = [inspectSessionMessages, inspectCardSessions, inspectPromptSizes];
