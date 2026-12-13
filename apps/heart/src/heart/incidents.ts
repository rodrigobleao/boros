import { BOROS_SLUG, type Incident, type LoggedEvent } from "@boros/shared";
import type { DetectorPass } from "../detectors";
import type { Heart } from "../heart";
import type { IncidentChange } from "../incidents";
import { titleOf } from "../incidents/follow-up";
import { postmortemBrief, postmortemReasons } from "../incidents/postmortem";
import { incidentLevel } from "../notifications/route";
import { wakeHeadWith } from "./spend-alarm";

/** The event log consumer that notifies incidents (HEART-183). */
export const INCIDENT_NOTIFY_CONSUMER = "incident-notifications";
/** kv: the incident was critical at some point (`incident.critical.<id>`), and its postmortem was asked for. */
const WAS_CRITICAL = "incident.critical.";
const POSTMORTEM = "incident.postmortem.";

type IncidentChanged = Extract<LoggedEvent, { kind: "incident.changed" }>;

const followed = new WeakSet<Heart>();

/** Incidents (HEART-98): the tick's detector signals become deduplicated incidents. */
export class HeartIncidents {
  /**
   * Follow one pass of the detector registry: open an incident per new problem, raise the count of a known one, and
   * resolve the ones whose detector stayed quiet long enough. A failure is reported and never breaks the tick.
   */
  trackIncidents(this: Heart, pass: DetectorPass): IncidentChange[] {
    this.followIncidentChanges();
    try {
      const changes = this.incidents.follow(pass, this.detectors.open());
      for (const c of changes)
        this.d.log?.warn(
          `incident ${c.incident.id} (${c.incident.detector}:${c.incident.key}) is ${c.to}: ${c.incident.summary}`,
        );
      return changes;
    } catch (e) {
      this.problem(e, "the incidents");
      return [];
    }
  }

  /**
   * Notify incidents from the event log (HEART-183, ADR 0090): a consumer of `incident.changed`, so every change is
   * told once whoever made it (a tick, an operator, the culprit service). Registered once per heart; the first time
   * it ever runs it starts at the log's end, so the changes made before it existed are never told.
   */
  followIncidentChanges(this: Heart): void {
    if (followed.has(this)) return;
    followed.add(this);
    try {
      if (this.eventConsumers.cursor(INCIDENT_NOTIFY_CONSUMER) === 0) {
        const last = this.d.db.get<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events")?.seq ?? 0;
        if (last > 0)
          this.d.db.run(
            "INSERT INTO event_consumers(name, seq, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING",
            INCIDENT_NOTIFY_CONSUMER,
            last,
            this.now().toISOString(),
          );
      }
      this.eventConsumers.register(INCIDENT_NOTIFY_CONSUMER, (event) =>
        event.kind === "incident.changed" ? this.notifyIncidentChange(event) : undefined,
      );
    } catch (e) {
      followed.delete(this);
      this.problem(e, "the incident notifications");
    }
  }

  /**
   * One incident change, one notification: the opening, each state change and the incident getting worse; a repeat
   * that only raises the count is no change, so it sends nothing. Only a critical incident pushes; any other is
   * passive and goes in its project's digest. A resolved incident that needs a postmortem asks the head for one, once.
   */
  async notifyIncidentChange(this: Heart, event: IncidentChanged): Promise<void> {
    const { data } = event;
    const incident = this.incidents.get(data.incident);
    if (!incident) return;
    const slug = incident.project === "" ? BOROS_SLUG : incident.project;
    if (data.severity === "critical") this.d.db.kvSet(`${WAS_CRITICAL}${incident.id}`, "1");
    const { title, body } = incidentNotification(incident, data);
    const level = incidentLevel(data.severity);
    await this.notifier.emit("heart.problem", title, body, `/p/${slug}/board`, { level });
    if (level !== "time_sensitive")
      this.digest.recordIncident(slug, { incident: incident.id, seq: event.seq, title, detail: body });
    if (data.to !== "resolved" || this.d.db.kvGet(`${POSTMORTEM}${incident.id}`)) return;
    const wasCritical = this.d.db.kvGet(`${WAS_CRITICAL}${incident.id}`) === "1";
    const reasons = postmortemReasons(incident, { wasCritical }, this.now());
    if (reasons.length === 0) return;
    this.d.db.kvSet(`${POSTMORTEM}${incident.id}`, reasons.join(","));
    wakeHeadWith(this, slug, postmortemBrief(incident, reasons));
  }
}

/** The text of an incident change's notification. */
export function incidentNotification(
  incident: Incident,
  change: IncidentChanged["data"],
): { title: string; body: string } {
  const name = titleOf(incident);
  const times = `${change.count} occurrence${change.count === 1 ? "" : "s"}`;
  if (change.from === null)
    return { title: `Incident (${change.severity}): ${name}`, body: incident.summary.slice(0, 300) };
  if (change.from === change.to)
    return {
      title: `Incident worse (${change.severity}): ${name}`,
      body: `${incident.summary.slice(0, 300)} (${times})`,
    };
  if (change.to === "resolved")
    return {
      title: `Incident resolved: ${name}`,
      body: `Quiet since ${incident.quietSince ?? incident.lastSeenAt}; ${times} since ${incident.openedAt}.`,
    };
  return { title: `Incident ${change.to}: ${name}`, body: `${incident.summary.slice(0, 300)} (${times})` };
}
