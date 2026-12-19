import type { AnalysisFinding, AnalysisProposal, ReviewState, ServerMessage } from "@boros/shared";

/**
 * The analysis report in the chat (HEART-83): what each finding says, whether it was applied or skipped, the measured
 * cost shown before a new analysis starts, and the PDF export. Nothing here estimates a cost.
 */

/** What `GET /api/projects/:slug/analyses/:type/last` answers: the heart's measurement of the last finished one. */
export interface LastAnalysis {
  last: { costUsd: number; tokens: number | null; at: string } | null;
}

/** The line shown before an analysis starts: the measured cost of the last one of its type, never an estimate. */
export function lastCostLine(type: string, answer: LastAnalysis | null | undefined): string {
  if (!answer) return `The cost of the last ${type} analysis is not loaded yet.`;
  const last = answer.last;
  if (!last) return `No ${type} analysis has finished yet, so there is no measured cost to show.`;
  const tokens = last.tokens === null ? "tokens not reported by its runtime" : `${last.tokens} tokens`;
  return `The last ${type} analysis cost $${last.costUsd.toFixed(2)} (${tokens}), measured when it ended at ${last.at}.`;
}

export type FindingState = "open" | "applied" | "skipped";

export function findingState(review: Pick<ReviewState, "applied" | "skipped">, index: number): FindingState {
  if (review.applied.includes(index)) return "applied";
  if (review.skipped.includes(index)) return "skipped";
  return "open";
}

/** The positions of findings that still wait for the user and have something to apply. */
export function applicableFindings(review: ReviewState): number[] {
  return review.report.findings.flatMap((f, i) =>
    findingState(review, i) === "open" && f.proposals.length > 0 ? [i] : [],
  );
}

/** The request path of apply or skip for a chat's review. */
export function reviewPath(chatId: string, verb: "apply" | "skip"): string {
  return `/api/chats/${encodeURIComponent(chatId)}/review/${verb}`;
}

/** Whether a message from the heart says this chat's report changed, so its messages are read again. */
export function reviewChanged(msg: ServerMessage, chatId: string): boolean {
  return msg.type === "review.updated" && msg.sessionId === chatId;
}

/** The body of apply or skip: one finding on its own, or all that are open. */
export function findingsBody(findings: number[]): { findings: number[] } {
  return { findings: [...findings] };
}

/** One line for a proposal: its action, the card it concerns and why. */
export function proposalLine(p: AnalysisProposal): string {
  const r = p as unknown as Record<string, unknown>;
  const action = String(r.action ?? r.command ?? "action");
  const card =
    typeof r.card === "string" ? ` ${r.card}` : Array.isArray(r.cards) ? ` ${r.cards.length} cards` : "";
  const reason = typeof r.reason === "string" ? `: ${r.reason}` : "";
  return `${action}${card}${reason}`;
}

/** The report as plain lines, the source of the PDF. */
export function reportLines(review: ReviewState): string[] {
  const { report } = review;
  const out: string[] = [`${report.type} analysis`, review.at, "", report.summary, ""];
  report.findings.forEach((f: AnalysisFinding, i) => {
    out.push(`${i + 1}. [${f.severity}] ${f.title} (${findingState(review, i)})`, `   ${f.detail}`);
    for (const e of f.evidence) out.push(`   Evidence (${e.source}, ${e.ref}): ${e.quote}`);
    for (const p of f.proposals) out.push(`   Proposal: ${proposalLine(p)}`);
    out.push("");
  });
  if (report.findings.length === 0) out.push("No findings.");
  return out;
}

const WRAP = 92;
const LINES_PER_PAGE = 54;

function wrap(line: string): string[] {
  if (line.length <= WRAP) return [line];
  const indent = /^\s*/.exec(line)?.[0] ?? "";
  const words = line.trim().split(/\s+/);
  const rows: string[] = [];
  let cur = indent;
  for (const w of words) {
    let word = w;
    while (word.length > WRAP - indent.length) {
      if (cur.trim()) rows.push(cur);
      rows.push(indent + word.slice(0, WRAP - indent.length));
      word = word.slice(WRAP - indent.length);
      cur = indent;
    }
    if (cur.trim() && cur.length + 1 + word.length > WRAP) {
      rows.push(cur);
      cur = indent + word;
    } else cur = cur.trim() ? `${cur} ${word}` : indent + word;
  }
  if (cur.trim()) rows.push(cur);
  return rows;
}

/** A PDF string literal: ASCII only, anything beyond Latin-1 becomes `?`, the rest is escaped. */
function pdfText(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 63;
    if (ch === "(" || ch === ")" || ch === "\\") out += `\\${ch}`;
    else if (c >= 32 && c < 127) out += ch;
    else if (c >= 160 && c <= 255) out += `\\${c.toString(8)}`;
    else out += c === 9 ? "    " : "?";
  }
  return out;
}

/** The report as a PDF document (A4, Helvetica, wrapped and paginated), built without a dependency. */
export function reportPdf(review: ReviewState): string {
  const rows = reportLines(review).flatMap(wrap);
  const pages: string[][] = [];
  for (let i = 0; i < rows.length; i += LINES_PER_PAGE) pages.push(rows.slice(i, i + LINES_PER_PAGE));
  if (pages.length === 0) pages.push([""]);
  // Objects: 1 catalog, 2 pages, 3 font, then a page and its content stream per page.
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  pages.forEach((page, i) => {
    const id = 4 + i * 2;
    const stream = `BT /F1 10 Tf 13 TL 50 790 Td ${page.map((l) => `(${pdfText(l)}) Tj T*`).join(" ")} ET`;
    objects[id] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`;
    objects[id + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

/** The file name of the exported report. */
export function pdfFileName(review: Pick<ReviewState, "report" | "at">): string {
  return `${review.report.type}-analysis-${review.at.slice(0, 10) || "report"}.pdf`;
}
