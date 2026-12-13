import type { Incident } from "@boros/shared";
import { titleOf } from "./follow-up";

/** An incident that lasted longer than this, from its opening to its resolution, needs a postmortem. */
export const POSTMORTEM_AFTER_MS = 60 * 60_000;

/**
 * The evidence facts a reporter sets for the triggers it alone can know: `dataLost: true` when the problem lost data,
 * `foundBy: "user"` when the user found it before boros did.
 */
export const DATA_LOST_FACT = "dataLost";
export const FOUND_BY_FACT = "foundBy";

/** Why an incident needs a postmortem. */
export const POSTMORTEM_REASONS = ["critical", "data_lost", "over_an_hour", "found_by_user"] as const;
export type PostmortemReason = (typeof POSTMORTEM_REASONS)[number];

/**
 * Why an incident needs a postmortem (HEART-183): it was critical at any point (`wasCritical`, or its severity now), it
 * lost data, it lasted over an hour (from its opening to its resolution, or to `now` while it is not resolved), or the
 * user found it before boros. Empty: no postmortem.
 */
export function postmortemReasons(
  incident: Incident,
  history: { wasCritical: boolean },
  now: Date,
): PostmortemReason[] {
  const reasons: PostmortemReason[] = [];
  if (history.wasCritical || incident.severity === "critical") reasons.push("critical");
  if (incident.evidence.facts[DATA_LOST_FACT] === true) reasons.push("data_lost");
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : now.getTime();
  if (end - Date.parse(incident.openedAt) > POSTMORTEM_AFTER_MS) reasons.push("over_an_hour");
  if (incident.evidence.facts[FOUND_BY_FACT] === "user") reasons.push("found_by_user");
  return reasons;
}

const WHY: Record<PostmortemReason, string> = {
  critical: "it was critical",
  data_lost: "it lost data",
  over_an_hour: "it lasted over an hour",
  found_by_user: "the user found it before boros did",
};

/** The brief that asks the head for an incident's postmortem: what happened, why it needs one, and what to write. */
export function postmortemBrief(incident: Incident, reasons: readonly PostmortemReason[]): string {
  const where = incident.project === "" ? "boros" : incident.project;
  return [
    `## Postmortem of incident ${incident.id} (HEART-183)`,
    "",
    `Incident ${incident.id} of ${where} (${incident.severity}, \`${incident.detector}\` detector) is ${incident.state}: ${titleOf(incident)}.`,
    `It needs a postmortem because ${reasons.map((r) => WHY[r]).join(", ")}.`,
    `Opened ${incident.openedAt}, resolved ${incident.resolvedAt ?? "not yet"}, ${incident.count} occurrence${incident.count === 1 ? "" : "s"}.`,
    `Last summary: ${incident.summary}`,
    "",
    "Create a card for its postmortem: what happened, the timeline, the root cause, why boros did not prevent or catch it sooner, and the fixes and lessons that keep it from coming back. Read the incident's events with the inspector tools first.",
  ].join("\n");
}
