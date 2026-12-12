import type { Incident } from "@boros/shared";

/** Why a resolved incident needs a postmortem (HEART-158). */
export type PostmortemReason = "critical" | "lost_data" | "long" | "found_by_user";

/** An incident open longer than this needs a postmortem. */
export const POSTMORTEM_AFTER_MS = 60 * 60_000;

/**
 * Evidence facts a signal or a report sets to mark the incident: `lostData: true` when data was lost, and
 * `foundBy: "user"` when the user saw the problem before any detector did.
 */
export const LOST_DATA_FACT = "lostData";
export const FOUND_BY_FACT = "foundBy";

const TEXT: Record<PostmortemReason, string> = {
  critical: "it was critical",
  lost_data: "data was lost",
  long: "it lasted over an hour",
  found_by_user: "the user found it before boros did",
};

/**
 * Why the incident needs a postmortem: it was critical, lost data, stayed open over an hour (until `resolvedAt`, or
 * now while it is open), or the user found it first. Empty: no postmortem.
 */
export function postmortemReasons(incident: Incident, until: Date): PostmortemReason[] {
  const reasons: PostmortemReason[] = [];
  if (incident.severity === "critical") reasons.push("critical");
  if (incident.evidence.facts[LOST_DATA_FACT] === true) reasons.push("lost_data");
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : until.getTime();
  if (end - Date.parse(incident.openedAt) > POSTMORTEM_AFTER_MS) reasons.push("long");
  if (incident.evidence.facts[FOUND_BY_FACT] === "user") reasons.push("found_by_user");
  return reasons;
}

/** The reasons in one phrase: "it was critical and it lasted over an hour". */
export function reasonsText(reasons: readonly PostmortemReason[]): string {
  const parts = reasons.map((r) => TEXT[r]);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The postmortem to fill in, posted on the incident's issue when it resolves. */
export function postmortemTemplate(incident: Incident, reasons: readonly PostmortemReason[]): string {
  return [
    "### Postmortem due",
    "",
    `This incident needs a postmortem because ${reasonsText(reasons)}.`,
    "",
    `- Opened ${incident.openedAt}, resolved ${incident.resolvedAt ?? "not yet"}, ${incident.count} occurrence${incident.count === 1 ? "" : "s"}.`,
    "",
    "#### What happened",
    "",
    "#### Impact",
    "",
    "#### Why boros did not prevent it or see it sooner",
    "",
    "#### What changes so it does not happen again",
  ].join("\n");
}
