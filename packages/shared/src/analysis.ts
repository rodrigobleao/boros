import { z } from "zod";
import { CARD_REF } from "./card-ref";
import { Acceptance, Card, CardPriority, CardRank, ModelOverride, WriteScope } from "./domain";
import { EditCardRequest, HeartAction, OperatorAction, RunCommandAction } from "./protocol";

/**
 * Analysis sessions (HEART-83, ADR 0087): a planning-role agent reads boros's own data read-only and answers one
 * question with a report. Every finding carries the evidence behind it; a proposal is one of the existing command
 * shapes, applied later by a separate, audited action, never by the session.
 */

/** The built-in analysis types. The heart reads the real list from `brain/analyses/`, one file per type. */
export const BUILTIN_ANALYSIS_TYPES = [
  "backlog",
  "throughput",
  "architecture",
  "messages",
  "incidents",
  "open",
] as const;

/** An analysis type is its file name in `brain/analyses/`: a new type is one new file. */
export const AnalysisType = z.string().regex(/^[a-z][a-z0-9-]*$/, "a lower-case slug such as backlog");
export type AnalysisType = z.infer<typeof AnalysisType>;

/** The read-only sources an analysis cites (`brain/protocols/analysis.md`). */
export const EVIDENCE_SOURCES = [
  "inspector",
  "event_log",
  "transcript",
  "user_message",
  "code",
  "docs",
  "ci",
  "web",
] as const;
export const EvidenceSource = z.enum(EVIDENCE_SOURCES);
export type EvidenceSource = z.infer<typeof EvidenceSource>;

/** One piece of evidence: where it was read (a tool call, event id, file and line, URL) and what it showed. */
export const AnalysisEvidence = z.strictObject({
  source: EvidenceSource,
  ref: z.string().trim().min(1).max(500),
  quote: z.string().trim().min(1).max(2_000),
});
export type AnalysisEvidence = z.infer<typeof AnalysisEvidence>;

/** The card of cancel_card, retry_card and update_card, as the head may write it; the heart resolves it. */
const CardRef = z.string().trim().regex(CARD_REF, "#12, repo#12 or an old AREA-N id");
/** The card of set_priority: the card's own id (`repo#12` or an old `AREA-N`), which the heart does not resolve. */
const CardId = Card.shape.id;
const Reason = z.string().trim().min(1).max(2_000);

/**
 * What an update_card proposal may change: the fields, and the rules between them, of the head's own update_card
 * (`CardChanges` in the heart's `sessions/protocol.ts`). Built lazily, as it reads `EditCardRequest` from protocol.ts.
 */
const cardChanges = () =>
  z
    .strictObject({
      title: EditCardRequest.shape.title,
      description: EditCardRequest.shape.description,
      descriptionAppend: EditCardRequest.shape.description,
      acceptance: Acceptance.optional(),
      dependsOn: Card.shape.dependsOn.optional(),
      consumes: Card.shape.consumes.optional(),
      produces: Card.shape.produces.optional(),
      writeScope: WriteScope.optional(),
      tokenBudget: Card.shape.tokenBudget.optional(),
      priority: EditCardRequest.shape.priority,
      rank: EditCardRequest.shape.rank,
      /** @deprecated give `priority`. */
      priorityCritical: EditCardRequest.shape.priorityCritical,
      lane: EditCardRequest.shape.lane,
      version: z.string().trim().min(1).max(64).regex(/^\S+$/, "one word, such as v0.4").optional(),
      modelOverride: ModelOverride.nullable().optional(),
    })
    .refine((c) => Object.keys(c).length > 0, "give at least one change")
    .refine(
      (c) => c.modelOverride === undefined || Object.keys(c).length === 1,
      "give modelOverride alone, without other changes",
    )
    .refine(
      (c) => c.description === undefined || c.descriptionAppend === undefined,
      "give description or descriptionAppend, not both",
    )
    .refine(
      (c) => c.priority === undefined || c.priorityCritical === undefined,
      "give priority or priorityCritical, not both",
    );

/**
 * A change an analysis proposes. Each is a head action as the heart already parses it: the commands of the head
 * (`run_command`), the operator actions (ADR 0043), the heart actions (HEART-157) and the card actions below, which
 * mirror the head's own; the heart validates them again with its own schema when the user applies them.
 */
export const AnalysisProposal = z.lazy(() =>
  z.union([
    RunCommandAction,
    OperatorAction,
    HeartAction,
    z.strictObject({ action: z.literal("cancel_card"), card: CardRef, reason: Reason }),
    z.strictObject({
      action: z.literal("retry_card"),
      card: CardRef,
      reason: Reason,
      from: z.enum(["branch", "scratch"]).optional(),
      instruction: z.string().trim().min(1).max(4_000).optional(),
    }),
    z.strictObject({
      action: z.literal("update_card"),
      card: CardRef,
      reason: Reason,
      changes: cardChanges(),
    }),
    z.strictObject({
      action: z.literal("set_priority"),
      cards: z
        .array(
          z.strictObject({
            card: CardId,
            priority: CardPriority,
            rank: CardRank.optional(),
          }),
        )
        .min(1)
        .max(50)
        .refine((cards) => new Set(cards.map((c) => c.card)).size === cards.length, "each card at most once"),
      reason: Reason,
    }),
  ]),
);
export type AnalysisProposal = z.infer<typeof AnalysisProposal>;

export const FINDING_SEVERITIES = ["info", "low", "medium", "high"] as const;
export const FindingSeverity = z.enum(FINDING_SEVERITIES);
export type FindingSeverity = z.infer<typeof FindingSeverity>;

/** A finding is a claim with its evidence: one without evidence is refused. */
export const AnalysisFinding = z.strictObject({
  title: z.string().trim().min(1).max(200),
  detail: z.string().trim().min(1).max(4_000),
  severity: FindingSeverity.default("info"),
  evidence: z.array(AnalysisEvidence).min(1, "a finding needs evidence"),
  proposals: z.array(AnalysisProposal).max(20).default([]),
});
export type AnalysisFinding = z.infer<typeof AnalysisFinding>;

/** The report an analysis session ends with, in a ```boros-analysis block. */
export const AnalysisReport = z.strictObject({
  type: AnalysisType,
  summary: z.string().trim().min(1).max(4_000),
  findings: z.array(AnalysisFinding).max(50),
});
export type AnalysisReport = z.infer<typeof AnalysisReport>;

const BLOCK = /```boros-analysis[ \t]*\r?\n([\s\S]*?)```/;

/** The analysis report in a session's final message, or why it has none. */
export function parseAnalysisReport(
  text: string,
): { ok: true; report: AnalysisReport } | { ok: false; error: string } {
  const m = BLOCK.exec(text);
  if (!m) return { ok: false, error: "no boros-analysis block" };
  let raw: unknown;
  try {
    raw = JSON.parse(m[1] ?? "");
  } catch {
    return { ok: false, error: "the boros-analysis block is not JSON" };
  }
  const r = AnalysisReport.safeParse(raw);
  if (r.success) return { ok: true, report: r.data };
  return { ok: false, error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}
