import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Incident } from "@boros/shared";
import { REPORT_FENCE } from "./report";

/** The runbook every incident type without one of its own uses (brain/runbooks/incident.md). */
export const GENERIC_RUNBOOK = "incident";

/** Where an incident type's runbook lives in the brain: `runbooks/<detector>.md`. */
export function runbookPath(brain: string, detector: string): string {
  return join(brain, "runbooks", `${detector.replace(/[^a-z0-9.-]/gi, "-")}.md`);
}

/** The runbook an incident type uses: its own when the brain has one, else the generic one; its name and text. */
export function runbookFor(brain: string, detector: string): { name: string; text: string } {
  const own = runbookPath(brain, detector);
  const name = existsSync(own) ? detector : GENERIC_RUNBOOK;
  return { name, text: readFileSync(runbookPath(brain, name), "utf8") };
}

/**
 * The operator session's instructions (HEART-130): the operator protocol (brain/protocols/operator.md), then the
 * runbook of the incident's type. Its tools are given by the session, never named here as fenced blocks.
 */
export function operatorInstructions(brain: string, detector: string): string {
  const protocol = readFileSync(join(brain, "protocols", "operator.md"), "utf8");
  const runbook = runbookFor(brain, detector);
  return `${protocol.trim()}\n\n---\n\n# Runbook: ${runbook.name}\n\n${runbook.text.trim()}\n`;
}

/** The incident as the operator's first turn gives it: what was seen, how often, and its evidence. */
export function incidentBrief(incident: Incident): string {
  const facts = Object.entries(incident.evidence.facts)
    .map(([key, value]) => `- ${key}: ${JSON.stringify(value)}`)
    .join("\n");
  return [
    `An incident opened. Handle it with your runbook, then end with your \`${REPORT_FENCE}\` report.`,
    "",
    `- Incident: #${incident.id}`,
    `- Type (detector): ${incident.detector}`,
    `- Key: ${incident.key}`,
    `- Project: ${incident.project === "" ? "boros (every project)" : incident.project}`,
    ...(incident.card ? [`- Card: ${incident.card}`] : []),
    `- Severity: ${incident.severity}`,
    `- State: ${incident.state}, seen ${incident.count} time${incident.count === 1 ? "" : "s"} since ${incident.openedAt}`,
    `- Summary: ${incident.summary}`,
    ...(facts ? ["", "Evidence:", facts] : []),
    ...(incident.evidence.events.length > 0
      ? [`Events in the log: ${incident.evidence.events.map((s) => `#${s}`).join(", ")}`]
      : []),
  ].join("\n");
}

/** The turn sent when the reply held no valid report: the operator gets one more chance to give it. */
export function reportAgain(why: string): string {
  return `Your reply has no valid \`${REPORT_FENCE}\` report (${why}). Answer now with only that block, as your protocol says; do not act again.`;
}
