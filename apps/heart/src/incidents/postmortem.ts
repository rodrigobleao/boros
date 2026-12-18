import type { Incident, SignalEvidence } from "@boros/shared";

/** An incident lasting longer than this needs a postmortem. */
export const POSTMORTEM_AFTER_MS = 60 * 60_000;

/**
 * The evidence facts a detector sets to mark an incident as needing a postmortem whatever its severity or length:
 * `lostData: true` when the problem lost data, `foundBy: "user"` when the user found it before boros did.
 */
export const LOST_DATA_FACT = "lostData";
export const FOUND_BY_FACT = "foundBy";

/**
 * The evidence fact the incidents set themselves once an incident was critical: a later reading may lower its severity
 * (a circuit breaker is critical while open and a warning while half-open), and the rule asks whether it ever was.
 */
export const WAS_CRITICAL_FACT = "wasCritical";

/** Why an incident needs a postmortem. */
export type PostmortemReason = "critical" | "lost-data" | "long" | "found-by-user";

/**
 * The evidence an incident stores when a later reading of its signal replaces the one it holds: the reading's own,
 * plus what the postmortem rule must not forget. An incident's row keeps only its latest severity and evidence, so
 * what made it need a postmortem is carried from reading to reading: that it was critical (`wasCritical`), that it
 * lost data and that the user found it first stay true even when a later reading is milder or leaves the fact out.
 */
export function keepPostmortemFacts(before: Incident, evidence: SignalEvidence): SignalEvidence {
  const kept: SignalEvidence["facts"] = {};
  if (before.severity === "critical" || before.evidence.facts[WAS_CRITICAL_FACT] === true)
    kept[WAS_CRITICAL_FACT] = true;
  if (before.evidence.facts[LOST_DATA_FACT] === true) kept[LOST_DATA_FACT] = true;
  if (before.evidence.facts[FOUND_BY_FACT] === "user") kept[FOUND_BY_FACT] = "user";
  return { events: evidence.events, facts: { ...evidence.facts, ...kept } };
}

/**
 * The postmortem rule (boros#1238): an incident needs a postmortem when it was critical at any time, lost data, lasted
 * over an hour (from its opening until it went quiet), or the user found it before boros did. Returns every reason
 * that holds, in that order; none means no postmortem. An incident not resolved yet is measured up to `now`.
 */
export function postmortemReasons(incident: Incident, now: Date): PostmortemReason[] {
  const reasons: PostmortemReason[] = [];
  if (incident.severity === "critical" || incident.evidence.facts[WAS_CRITICAL_FACT] === true)
    reasons.push("critical");
  if (incident.evidence.facts[LOST_DATA_FACT] === true) reasons.push("lost-data");
  const end = incident.quietSince ?? incident.resolvedAt;
  const endMs = end === null ? now.getTime() : Date.parse(end);
  if (endMs - Date.parse(incident.openedAt) > POSTMORTEM_AFTER_MS) reasons.push("long");
  if (incident.evidence.facts[FOUND_BY_FACT] === "user") reasons.push("found-by-user");
  return reasons;
}

/** Whether an incident needs a postmortem (`postmortemReasons` names why). */
export function needsPostmortem(incident: Incident, now: Date): boolean {
  return postmortemReasons(incident, now).length > 0;
}

const REASON_TEXT: Record<PostmortemReason, string> = {
  critical: "it was critical",
  "lost-data": "it lost data",
  long: "it lasted over an hour",
  "found-by-user": "the user found it before boros did",
};

/** The request a resolved incident that needs a postmortem sends to its project's head. */
export function postmortemRequest(incident: Incident, title: string, reasons: PostmortemReason[]): string {
  const end = incident.quietSince ?? incident.resolvedAt ?? incident.lastSeenAt;
  return [
    `Incident ${incident.id} (${incident.severity}, \`${incident.detector}\`) is resolved and needs a postmortem: ${reasons.map((r) => REASON_TEXT[r]).join(", ")}.`,
    `${title}: ${incident.summary.slice(0, 300)}`,
    `Opened ${incident.openedAt}, quiet since ${end}, ${incident.count} occurrence${incident.count === 1 ? "" : "s"}.`,
    "Write a blameless postmortem: the timeline, the root cause, how it was detected (and why not sooner), and the cards that keep it from happening again.",
  ].join("\n");
}
