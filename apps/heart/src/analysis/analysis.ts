import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type AnalysisReport, type Project, parseAnalysisReport, ReviewState } from "@boros/shared";
import { z } from "zod";

/**
 * Analysis sessions in the heart (HEART-83, ADR 0087): what a session of a type is told, how its report is checked,
 * and what the heart keeps of it. Nothing here changes anything: the proposals of a report are applied one by one,
 * through the audited head actions, by `Heart.applyFindings`.
 */

/** How many times a session is asked again for a report the heart refused, before the chat tells the user. */
export const REPORT_RETRIES = 2;

/** The analysis types the brain defines: one file each in `brain/analyses/`. */
export function analysisTypes(brainDir: string): string[] {
  const dir = join(brainDir, "analyses");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3))
    .sort();
}

/** What an analysis session is told: the Constitution, the analysis protocol, its type's file and the project. */
export function analysisInstructions(brainDir: string, project: Project, type: string): string {
  const read = (rel: string): string => {
    const p = join(brainDir, rel);
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
  };
  return [
    read("constitution.md"),
    read("protocols/analysis.md"),
    read(`analyses/${type}.md`),
    `## Project: ${project.name} (${project.slug})\nRepositories: ${project.repos.map((r) => `${r.name} (${r.github})`).join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");
}

/** The message that opens an analysis session. */
export function analysisBrief(type: string, project: Project): string {
  return `Run the ${type} analysis of ${project.name} (${project.slug}) now: read your sources, then finish with the boros-analysis block.`;
}

/** The message that asks a session again for a report the heart refused, saying why. */
export function reportRefusal(why: string): string {
  return `Your report was refused: ${why}. Every finding needs at least one evidence entry you read, and every proposal one of the existing command shapes. Answer again with the corrected boros-analysis block.`;
}

/** What a reply holds: a valid report, none (no block), or a refused one with the reason. */
export type ReportReading =
  | { kind: "report"; report: AnalysisReport }
  | { kind: "none" }
  | { kind: "refused"; why: string };

/** The report in a session's reply, checked against the type the chat runs. */
export function readReport(text: string, type: string): ReportReading {
  // Only a fenced block is a report: a reply that merely names boros-analysis is an ordinary answer.
  if (!/```boros-analysis/.test(text)) return { kind: "none" };
  const parsed = parseAnalysisReport(text);
  if (!parsed.ok) return { kind: "refused", why: parsed.error };
  if (parsed.report.type !== type)
    return { kind: "refused", why: `its type is ${parsed.report.type}, this chat runs the ${type} analysis` };
  return { kind: "report", report: parsed.report };
}

/** What the heart measured of one analysis: read from the session's own cost and token totals, never estimated. */
export const AnalysisCost = z.object({
  type: z.string(),
  project: z.string(),
  session: z.string(),
  costUsd: z.number(),
  /** Null when the runtime reported no usage for the session. */
  tokens: z.number().nullable(),
  at: z.string(),
});
export type AnalysisCost = z.infer<typeof AnalysisCost>;

const ChatMark = z.object({
  type: z.string(),
  project: z.string(),
  reported: z.boolean(),
  retries: z.number(),
});
type ChatMark = z.infer<typeof ChatMark>;

interface Kv {
  kvGet(key: string): string | null;
  kvSet(key: string, value: string): void;
}

/** What the heart keeps of analyses, in the kv table (a restart loses nothing): the chats, their reviews and costs. */
export class AnalysisStore {
  constructor(private readonly kv: Kv) {}

  private read<T>(key: string, schema: z.ZodType<T>): T | null {
    const raw = this.kv.kvGet(key);
    if (raw === null) return null;
    try {
      const r = schema.safeParse(JSON.parse(raw));
      return r.success ? r.data : null;
    } catch {
      return null;
    }
  }

  /** Mark a chat as an analysis of `type`: it is revived with the analysis's sources, whatever the user asks next. */
  begin(session: string, project: string, type: string): void {
    this.kv.kvSet(
      `analysis.chat.${session}`,
      JSON.stringify({ type, project, reported: false, retries: 0 } satisfies ChatMark),
    );
  }

  /** The analysis a chat runs, or null when it is no analysis chat. */
  chat(session: string): ChatMark | null {
    return this.read(`analysis.chat.${session}`, ChatMark);
  }

  /** Count one more refusal of the chat's report: the retries it has used. */
  refused(session: string): number {
    const mark = this.chat(session);
    if (!mark) return 0;
    const next = { ...mark, retries: mark.retries + 1 };
    this.kv.kvSet(`analysis.chat.${session}`, JSON.stringify(next));
    return next.retries;
  }

  /** Keep an accepted report as the chat's review; the earlier applied and skipped findings go with a new report. */
  accept(session: string, report: AnalysisReport, at: string): ReviewState {
    const mark = this.chat(session);
    if (mark)
      this.kv.kvSet(`analysis.chat.${session}`, JSON.stringify({ ...mark, reported: true, retries: 0 }));
    const review: ReviewState = { type: report.type, report, applied: [], skipped: [], at };
    this.kv.kvSet(`analysis.review.${session}`, JSON.stringify(review));
    return review;
  }

  review(session: string): ReviewState | null {
    return this.read(`analysis.review.${session}`, ReviewState);
  }

  /** Mark findings of a chat's review as applied or skipped. */
  mark(session: string, kind: "applied" | "skipped", findings: number[]): ReviewState | null {
    const review = this.review(session);
    if (!review) return null;
    const next: ReviewState = {
      ...review,
      [kind]: [...new Set([...review[kind], ...findings])].sort((a, b) => a - b),
    };
    this.kv.kvSet(`analysis.review.${session}`, JSON.stringify(next));
    return next;
  }

  /** Record what an analysis cost: the last one of a type in a project is what `last` returns. */
  recordCost(cost: AnalysisCost): void {
    this.kv.kvSet(`analysis.cost.${cost.project}.${cost.type}`, JSON.stringify(cost));
  }

  last(project: string, type: string): AnalysisCost | null {
    return this.read(`analysis.cost.${project}.${type}`, AnalysisCost);
  }
}
