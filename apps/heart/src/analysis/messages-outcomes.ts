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

/**
 * What became of one outcome of a report (the state rules are in docs/architecture.md): a memory outcome is `applied`
 * or `failed` at once; a card outcome is `running` while its action runs in `batch` at `position`, then follows that
 * head action: `applied` when it is done, `failed` with why when it failed or did not run.
 */
const OutcomeResult = z.object({
  outcome: z.number(),
  state: z.enum(["running", "applied", "failed"]),
  result: z.string(),
  batch: z.string().optional(),
  position: z.number().optional(),
  /** The placeholder of the card a create_cards outcome makes, to name the card it became. */
  placeholder: z.string().optional(),
});
export type OutcomeResult = z.infer<typeof OutcomeResult>;

const Results = z.object({ at: z.string(), results: z.array(OutcomeResult) });
type Results = z.infer<typeof Results>;

const resultsKey = (sessionId: string): string => `analysis.outcomes.${sessionId}`;

/** The outcomes of a chat's last report that ran, with their results. */
export function outcomeResults(h: Heart, sessionId: string): Results | null {
  const raw = h.d.db.kvGet(resultsKey(sessionId));
  if (!raw) return null;
  try {
    const r = Results.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch (e) {
    h.d.log?.warn(`the messages outcomes of ${sessionId} are unreadable: ${reasonOf(e)}`);
    return null;
  }
}

/** The open card a request joins, or null when it is unknown or closed: a new card is made then. Read from the cache. */
function joinable(h: Heart, project: string, ref: string | undefined): string | null {
  if (!ref) return null;
  const found = h.cardByRef(project, h.cachedCards(project), ref);
  if (found.ok && found.card.status !== "done" && found.card.status !== "cancelled") return found.card.id;
  h.d.log?.warn(
    `${project}: a messages request names ${ref}, which it cannot join (${found.ok ? `it is ${found.card.status}` : found.reason}): a new card is made`,
  );
  return null;
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A batch's placeholders and the card ids the heart gave them. */
const Assigned = z.array(z.tuple([z.string(), z.string()]));

/**
 * Bring a chat's `running` card outcomes in step with the head actions they ran as: `applied` when the action is done,
 * `failed` with why when it failed or did not run, still `running` while a batch is being run or resumed. After a
 * restart the heart resumes the batch by itself (`resumeHeadBatches`); this reads what became of it, also when the
 * review is next served (`recoverInterrupted`).
 */
export function settleOutcomes(h: Heart, sessionId: string): Results | null {
  const held = outcomeResults(h, sessionId);
  if (!held?.results.some((r) => r.state === "running")) return held;
  let changed = false;
  const results = held.results.map((r): OutcomeResult => {
    if (r.state !== "running" || r.batch === undefined || r.position === undefined) return r;
    const row = h.d.db.get<{ state: string; result: string | null }>(
      "SELECT state, result FROM head_actions WHERE batch = ? AND position = ?",
      r.batch,
      r.position,
    );
    if (!row) {
      changed = true;
      return { ...r, state: "failed", result: "its action's record is gone" };
    }
    if (row.state === "failed" || row.state === "not_run") {
      changed = true;
      return {
        ...r,
        state: "failed",
        result: row.result ?? `it ${row.state === "failed" ? "failed" : "did not run"}`,
      };
    }
    if (row.state !== "done") return r;
    changed = true;
    const made = h.d.db.get<{ assigned: string }>("SELECT assigned FROM head_batches WHERE id = ?", r.batch);
    const ids = Assigned.safeParse(JSON.parse(made?.assigned ?? "[]"));
    const created = ids.success
      ? ids.data.find(([placeholder]) => placeholder === r.placeholder)?.[1]
      : undefined;
    return { ...r, state: "applied", result: created ? `created ${created}` : (row.result ?? "done") };
  });
  if (!changed) return held;
  const next = { at: held.at, results };
  h.d.db.kvSet(resultsKey(sessionId), JSON.stringify(next));
  return next;
}

/**
 * Apply the outcomes of the messages report a chat just had accepted, once each. Everything up to the batches runs
 * without an await, so a restart never cuts it: memory outcomes are written and recorded, and the card outcomes are
 * recorded `running` with the persisted batch they run in (one per project), which a restarted heart resumes. An
 * outcome already recorded for this report (a duplicate) runs nothing; a refused or failed one is recorded with why and
 * not retried. Resolves with what became of each outcome that ran now.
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
  const held = outcomeResults(h, sessionId);
  const recorded = held?.at === at ? held.results : [];
  const project = h.projects.get(mark.project);
  const repo = project.repos[0]?.name ?? "";
  const boros = h.projects.list().find((p) => p.slug === BOROS_SLUG);
  const store = memoryStore(h);
  const now: OutcomeResult[] = [];
  const cards = new Map<string, { outcome: number; action: HeadAction; placeholder: string }[]>();
  for (const [i, outcome] of read.outcomes.entries()) {
    // Already run for this report (a duplicate): nothing runs twice.
    if (recorded.some((r) => r.outcome === i)) continue;
    const placeholder = `MSG-?${i + 1}`;
    const step = outcomeStep(outcome, {
      project: project.slug,
      repo,
      borosRepo: boros?.repos[0]?.name ?? null,
      remembered: (scope, name) =>
        store
          .list(scope === "global" ? "global" : { project: project.slug })
          .items.some((item) => item.name === name),
      joinable: outcome.outcome.kind === "request" ? joinable(h, project.slug, outcome.outcome.joins) : null,
      placeholder,
    });
    if (step.kind === "refused") now.push({ outcome: i, state: "failed", result: step.why });
    else if (step.kind === "memory")
      try {
        now.push({
          outcome: i,
          state: "applied",
          result: runMemoryAction(h, project.slug, step.action, sessionId, step.source),
        });
      } catch (e) {
        now.push({ outcome: i, state: "failed", result: reasonOf(e) });
      }
    else
      cards.set(step.project, [
        ...(cards.get(step.project) ?? []),
        { outcome: i, action: step.action, placeholder },
      ]);
  }
  const batches: string[] = [];
  for (const [slug, steps] of cards) {
    const batch = h.openBatch(
      slug,
      sessionId,
      steps.map((s) => ({ action: s.action })),
      false,
      false,
    );
    batches.push(batch);
    for (const [position, s] of steps.entries())
      now.push({
        outcome: s.outcome,
        state: "running",
        result: `${s.action.action} is running`,
        batch,
        position,
        ...(s.action.action === "create_cards" ? { placeholder: s.placeholder } : {}),
      });
  }
  if (now.length === 0) return [];
  h.d.db.kvSet(
    resultsKey(sessionId),
    JSON.stringify({ at, results: [...recorded, ...now].sort((a, b) => a.outcome - b.outcome) }),
  );
  // From here a restart loses nothing: the batches are persisted and resumed at boot, and settleOutcomes reads them.
  for (const batch of batches)
    try {
      await h.runBatch(batch);
    } catch (e) {
      h.d.log?.warn(`the messages outcomes of ${sessionId} stopped: ${reasonOf(e)}`);
    } finally {
      h.settleBatch(batch);
    }
  const settled = settleOutcomes(h, sessionId)?.results ?? [];
  const ran = settled.filter((r) => now.some((n) => n.outcome === r.outcome));
  const applied = ran.filter((r) => r.state === "applied").length;
  const failed = ran.filter((r) => r.state === "failed").map((r) => `outcome ${r.outcome + 1}: ${r.result}`);
  h.sessionMessage(
    mark.project,
    sessionId,
    `Applied ${applied} of ${ran.length} messages outcome(s).${failed.length > 0 ? ` Failed: ${failed.join("; ")}` : ""}`,
  );
  return ran;
}
