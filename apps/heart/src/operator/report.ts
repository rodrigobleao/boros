import type { Incident } from "@boros/shared";
import { z } from "zod";

/** The fence the operator's report comes in (brain/protocols/operator.md). */
export const REPORT_FENCE = "boros-operator";

/**
 * The operator's report (HEART-130, ADR 0087): the four steps of its runbook, each in words, and whether the
 * verification held. What it did is not in the report: the heart lists the tools it called, with their results.
 */
export const OperatorReport = z.strictObject({
  /** What is wrong and why, from what the operator read. */
  diagnose: z.string().trim().min(1).max(4_000),
  /** What stops the harm now, or why nothing needed to. */
  mitigate: z.string().trim().min(1).max(4_000),
  /** What removes the cause: an action taken, a FIX card filed, or why there is none. */
  fix: z.string().trim().min(1).max(4_000),
  /** How the operator checked the mitigation holds, and what it saw. */
  verify: z.string().trim().min(1).max(4_000),
  /** Whether the verification held: the incident is then mitigated, and its quiet check resolves it. */
  verified: z.boolean(),
});
export type OperatorReport = z.infer<typeof OperatorReport>;

/** The four steps, in the order the report gives them. */
export const REPORT_STEPS = ["diagnose", "mitigate", "fix", "verify"] as const;

const STEP_TITLES: Record<(typeof REPORT_STEPS)[number], string> = {
  diagnose: "Diagnose",
  mitigate: "Mitigate",
  fix: "Fix",
  verify: "Verify",
};

/** A tool the operator called in its run, with what it answered. */
export interface OperatorActed {
  tool: string;
  result: string;
}

/** The operator's report read from its reply: the last `boros-operator` block, or why there is none that holds. */
export function parseOperatorReport(
  text: string,
): { ok: true; report: OperatorReport } | { ok: false; why: string } {
  const blocks = [...text.matchAll(new RegExp(`\`\`\`${REPORT_FENCE}\\s*\\n([\\s\\S]*?)\`\`\``, "g"))];
  const last = blocks.at(-1)?.[1];
  if (last === undefined) return { ok: false, why: `no \`${REPORT_FENCE}\` block` };
  let raw: unknown;
  try {
    raw = JSON.parse(last);
  } catch (e) {
    return { ok: false, why: `the report is not JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = OperatorReport.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      why: parsed.error.issues.map((i) => `${i.path.join(".") || "report"}: ${i.message}`).join("; "),
    };
  return { ok: true, report: parsed.data };
}

/** How the Boros Head chat and the digest name an incident. */
export function incidentName(incident: Pick<Incident, "id" | "detector" | "summary">): string {
  return `incident #${incident.id} (${incident.detector}): ${incident.summary.slice(0, 200)}`;
}

/**
 * The report as the user reads it in the Boros Head chat: the four steps, then every action the operator ran, each
 * listed in the digest with its undo (ADR 0026).
 */
export function reportText(
  incident: Pick<Incident, "id" | "detector" | "summary">,
  report: OperatorReport,
  acted: readonly OperatorActed[],
): string {
  const steps = REPORT_STEPS.map((step) => `**${STEP_TITLES[step]}.** ${report[step]}`);
  const actions =
    acted.length === 0
      ? "No action taken."
      : `Actions (each in the digest, with its undo when it has one):\n${acted.map((a) => `- \`${a.tool}\`: ${a.result}`).join("\n")}`;
  const outcome = report.verified
    ? "The mitigation held: the incident is mitigated until its detector stays quiet."
    : "The mitigation is not verified: the incident stays open.";
  return [`### Operator report: ${incidentName(incident)}`, ...steps, actions, outcome].join("\n\n");
}

/** The text of a run that ended without a valid report, for the same chat. */
export function failedReportText(
  incident: Pick<Incident, "id" | "detector" | "summary">,
  why: string,
  acted: readonly OperatorActed[],
): string {
  const actions =
    acted.length === 0 ? "It took no action." : `It ran: ${acted.map((a) => `\`${a.tool}\``).join(", ")}.`;
  return `### Operator report: ${incidentName(incident)}\n\nThe operator ended without its four-step report (${why}). ${actions} The incident stays open.`;
}
