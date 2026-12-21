import { type AnalysisReport, CardRefInput, MemoryName, MemoryType } from "@boros/shared";
import { z } from "zod";
import type { Heart } from "../heart";
import { type MemoryAction, memoryStore, runMemoryAction } from "../memory/actions";
import { BOROS_SLUG } from "../projects";
import type { HeadAction } from "../sessions/protocol";

/**
 * What the heart does with an accepted messages analysis (boros#795). Beside its report the session lists, in a
 * ```boros-messages block, the outcomes its findings call for: a stated preference or rule becomes a memory item, a
 * stated principle about how boros runs a card that edits docs/principles.md, and a feature request a near-term
 * backlog card, or more text on the open card that already covers it. Each outcome names its finding, and its source
 * is that finding's `user_message` evidence. Outcomes run through the audited memory and card actions, once each.
 */

/** The analysis type whose outcomes this module applies. */
export const MESSAGES_TYPE = "messages";

const Finding = z.number().int().min(0);
const Title = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1).max(4_000);

export const MessagesOutcome = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preference"),
    finding: Finding,
    /** The memory item: an existing item's name when it is on the same subject, so it is updated. */
    name: MemoryName,
    description: z.string().trim().min(1).max(300),
    type: MemoryType,
    body: Text,
    /** Default: the analysed project's memory. */
    scope: z.enum(["global", "project"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("principle"),
    finding: Finding,
    title: Title,
    /** The principle as docs/principles.md should state it. */
    principle: Text,
  }),
  z.strictObject({
    kind: z.literal("request"),
    finding: Finding,
    title: Title,
    description: Text,
    /** The open card that already covers it (`#12`, `repo#12`): the request joins it. */
    joins: CardRefInput.optional(),
  }),
]);
export type MessagesOutcome = z.infer<typeof MessagesOutcome>;

const MessagesBlock = z.strictObject({ outcomes: z.array(MessagesOutcome).max(50) });

/** The user's message an outcome comes from: its finding's first `user_message` evidence. */
export interface SourceMessage {
  ref: string;
  quote: string;
}

/** An outcome with its source, or why it is refused. */
export type ReadOutcome =
  | { outcome: MessagesOutcome; source: SourceMessage }
  | { outcome: MessagesOutcome; refused: string };

const BLOCK = /```boros-messages[ \t]*\r?\n([\s\S]*?)```/;

/** The outcomes of a messages analysis reply, checked against its report; an error when the block is unreadable. */
export function readOutcomes(
  text: string,
  report: AnalysisReport,
): { ok: true; outcomes: ReadOutcome[] } | { ok: false; error: string } {
  const m = BLOCK.exec(text);
  if (!m) return { ok: true, outcomes: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(m[1] ?? "");
  } catch (e) {
    return {
      ok: false,
      error: `the boros-messages block is not JSON (${e instanceof Error ? e.message : e})`,
    };
  }
  const parsed = MessagesBlock.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    };
  return {
    ok: true,
    outcomes: parsed.data.outcomes.map((outcome) => {
      const finding = report.findings[outcome.finding];
      if (!finding) return { outcome, refused: `the report has no finding ${outcome.finding}` };
      const said = finding.evidence.find((e) => e.source === "user_message");
      if (!said) return { outcome, refused: `finding ${outcome.finding} quotes no user message` };
      return { outcome, source: { ref: said.ref, quote: said.quote } };
    }),
  };
}

/** How a source message is written on a memory item and in a card. */
export function sourceLine(source: SourceMessage): string {
  return `user message ${source.ref}: "${source.quote}"`;
}

/** What one outcome runs: a memory action, or a card action in a project; `refused` when it cannot run. */
export type OutcomeStep =
  | { kind: "memory"; action: MemoryAction; source: string }
  | { kind: "card"; project: string; action: HeadAction }
  | { kind: "refused"; why: string };

/** What the heart knows when it turns an outcome into its step. */
export interface OutcomeContext {
  /** The analysed project and the repository its new cards go to. */
  project: string;
  repo: string;
  /** boros's own repository, null when boros is no registered project. */
  borosRepo: string | null;
  /** Whether a memory item of this name exists in the scope the outcome writes. */
  remembered: (scope: "global" | "project", name: string) => boolean;
  /** The id of the open card a request joins, or null when it is unknown, done or cancelled. */
  joinable: string | null;
  /** The placeholder id of a new card (`MSG-?1`). */
  placeholder: string;
}

/** The step an outcome becomes. Pure: the heart reads the memory and the cards for it. */
export function outcomeStep(read: ReadOutcome, ctx: OutcomeContext): OutcomeStep {
  if ("refused" in read) return { kind: "refused", why: read.refused };
  const { outcome, source } = read;
  const from = `From the ${sourceLine(source)}`;
  switch (outcome.kind) {
    case "preference": {
      const scope = outcome.scope ?? "project";
      const fields = {
        name: outcome.name,
        description: outcome.description,
        type: outcome.type,
        body: outcome.body,
        scope,
      };
      // An item on the same subject is updated, so memory never holds two that contradict each other.
      const action: MemoryAction = ctx.remembered(scope, outcome.name)
        ? { action: "update", ...fields }
        : { action: "remember", ...fields };
      return { kind: "memory", action, source: sourceLine(source) };
    }
    case "principle":
      if (!ctx.borosRepo) return { kind: "refused", why: `${BOROS_SLUG} is no registered project` };
      return {
        kind: "card",
        project: BOROS_SLUG,
        action: {
          action: "create_cards",
          cards: [
            {
              id: ctx.placeholder,
              title: `Principles: ${outcome.title}`,
              repo: ctx.borosRepo,
              type: "docs",
              description: `Edit docs/principles.md to state this principle about how boros runs:\n\n${outcome.principle}\n\n${from}`,
              backlog: "near-term",
            },
          ],
        },
      };
    case "request":
      if (ctx.joinable)
        return {
          kind: "card",
          project: ctx.project,
          action: {
            action: "update_card",
            card: ctx.joinable,
            reason: `the user asked for it again: ${outcome.title}`,
            changes: { descriptionAppend: `Asked again: ${outcome.description}\n\n${from}` },
          },
        };
      return {
        kind: "card",
        project: ctx.project,
        action: {
          action: "create_cards",
          cards: [
            {
              id: ctx.placeholder,
              title: outcome.title,
              repo: ctx.repo,
              type: "feat",
              description: `${outcome.description}\n\n${from}`,
              backlog: "near-term",
            },
          ],
        },
      };
  }
}

/** What became of one outcome of a report: `applied` with the action's result, or `failed` with why. */
export interface OutcomeResult {
  outcome: number;
  state: "applied" | "failed";
  result: string;
}

const Results = z.object({
  at: z.string(),
  results: z.array(
    z.object({ outcome: z.number(), state: z.enum(["applied", "failed"]), result: z.string() }),
  ),
});
type Results = z.infer<typeof Results>;

const resultsKey = (sessionId: string): string => `analysis.outcomes.${sessionId}`;

/** The outcomes of a chat's last report that ran, with their results. */
export function outcomeResults(h: Heart, sessionId: string): Results | null {
  const raw = h.d.db.kvGet(resultsKey(sessionId));
  if (!raw) return null;
  try {
    const r = Results.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

function record(h: Heart, sessionId: string, at: string, result: OutcomeResult): void {
  const held = outcomeResults(h, sessionId);
  const results = held && held.at === at ? held.results : [];
  h.d.db.kvSet(resultsKey(sessionId), JSON.stringify({ at, results: [...results, result] }));
}

/** The open card a request joins, or null (and why) when it is unknown or closed: a new card is made then. */
async function joinable(h: Heart, project: string, ref: string | undefined): Promise<string | null> {
  if (!ref) return null;
  try {
    return (await h.unfinishedCard(h.projects.get(project), ref)).id;
  } catch (e) {
    h.d.log?.warn(`${project}: a messages request names ${ref}, which it cannot join: ${reasonOf(e)}`);
    return null;
  }
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A batch's placeholders and the card ids the heart gave them. */
const Assigned = z.array(z.tuple([z.string(), z.string()]));

/** Run a card step as its own persisted, audited one-action batch, as an analysis proposal runs. */
async function runCardStep(
  h: Heart,
  sessionId: string,
  project: string,
  action: HeadAction,
): Promise<string> {
  const batch = h.openBatch(project, sessionId, [{ action }], false, false);
  try {
    const { failures, results } = await h.runBatch(batch);
    if (failures.length > 0) throw new Error(failures.join("; "));
    const row = h.d.db.get<{ state: string; result: string | null }>(
      "SELECT state, result FROM head_actions WHERE batch = ? ORDER BY position LIMIT 1",
      batch,
    );
    if (row?.state !== "done")
      throw new Error(`it did not run (${row?.state ?? "unknown"}${row?.result ? `: ${row.result}` : ""})`);
    if (action.action === "update_card") return `joined ${action.card}`;
    const made = h.d.db.get<{ assigned: string }>("SELECT assigned FROM head_batches WHERE id = ?", batch);
    const ids = Assigned.safeParse(JSON.parse(made?.assigned ?? "[]"));
    const created = ids.success ? ids.data.map(([, id]) => id) : [];
    return [...results, created.length > 0 ? `created ${created.join(", ")}` : `${action.action} done`].join(
      " ",
    );
  } finally {
    h.settleBatch(batch);
  }
}

/**
 * Apply the outcomes of the messages report a chat just had accepted (`at`), one at a time and once each: an outcome
 * already recorded for that report is not run again, and a newer report stops the run. A refused or failed outcome is
 * recorded with why and not retried. Resolves with what became of each outcome that ran now.
 */
export async function applyMessagesOutcomes(
  h: Heart,
  sessionId: string,
  text: string,
): Promise<OutcomeResult[]> {
  const mark = h.analyses.chat(sessionId);
  const review = h.analyses.review(sessionId);
  if (!mark || !review || review.report.type !== MESSAGES_TYPE) return [];
  const at = review.at;
  const read = readOutcomes(text, review.report);
  if (!read.ok) {
    h.sessionMessage(mark.project, sessionId, `The messages outcomes were not applied: ${read.error}.`);
    return [];
  }
  const project = h.projects.get(mark.project);
  const repo = project.repos[0]?.name ?? "";
  const boros = h.projects.list().find((p) => p.slug === BOROS_SLUG);
  const store = memoryStore(h);
  const ran: OutcomeResult[] = [];
  for (const [i, outcome] of read.outcomes.entries()) {
    // A newer report replaced this one: its outcomes are never acted on (late).
    if (h.analyses.review(sessionId)?.at !== at) break;
    const done = outcomeResults(h, sessionId);
    // Already run for this report (a duplicate): nothing runs twice.
    if (done?.at === at && done.results.some((r) => r.outcome === i)) continue;
    const step = outcomeStep(outcome, {
      project: project.slug,
      repo,
      borosRepo: boros?.repos[0]?.name ?? null,
      remembered: (scope, name) =>
        store
          .list(scope === "global" ? "global" : { project: project.slug })
          .items.some((item) => item.name === name),
      joinable:
        outcome.outcome.kind === "request" ? await joinable(h, project.slug, outcome.outcome.joins) : null,
      placeholder: `MSG-?${i + 1}`,
    });
    let result: OutcomeResult;
    try {
      if (step.kind === "refused") throw new Error(step.why);
      const text =
        step.kind === "memory"
          ? runMemoryAction(h, project.slug, step.action, sessionId, step.source)
          : await runCardStep(h, sessionId, step.project, step.action);
      result = { outcome: i, state: "applied", result: text };
    } catch (e) {
      result = { outcome: i, state: "failed", result: reasonOf(e) };
    }
    record(h, sessionId, at, result);
    ran.push(result);
  }
  if (ran.length > 0) {
    const applied = ran.filter((r) => r.state === "applied").length;
    const failed = ran
      .filter((r) => r.state === "failed")
      .map((r) => `outcome ${r.outcome + 1}: ${r.result}`);
    h.sessionMessage(
      mark.project,
      sessionId,
      `Applied ${applied} of ${ran.length} messages outcome(s).${failed.length > 0 ? ` Failed: ${failed.join("; ")}` : ""}`,
    );
  }
  return ran;
}
