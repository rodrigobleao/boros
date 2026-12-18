import { BOROS_SLUG, type Incident, type LoggedEvent } from "@boros/shared";
import type { DetectorPass } from "../detectors";
import type { Heart } from "../heart";
import type { IncidentChange } from "../incidents";
import { titleOf } from "../incidents/follow-up";
import { incidentLevel } from "../notifications/route";
import { CULPRIT_DETECTOR } from "../update/culprit";
import { registerHeartModule } from "./registry";

/** The event log consumer that notifies incidents (HEART-183). */
export const INCIDENT_NOTIFY_CONSUMER = "incident-notifications";

/**
 * The kv key holding when the incident notifications began on this heart's database: changes recorded before were
 * made by a release without them, and are never told (ADR 0096).
 */
export const INCIDENT_NOTIFY_SINCE = "incident-notifications.since";

/**
 * Detectors that tell the user themselves (ADR 0096): `opening` when their own alert is the incident's opening
 * notification (the spend alarm, the prompt growth), `all` when their own notification is the only one for the whole
 * incident (the culprit of a broken release, ADR 0082).
 */
export const TOLD_BY_DETECTOR: Readonly<Record<string, "opening" | "all">> = {
  "spend-rate": "opening",
  "prompt-growth": "opening",
  [CULPRIT_DETECTOR]: "all",
};

type IncidentChanged = Extract<LoggedEvent, { kind: "incident.changed" }>;

/** Incidents (HEART-98): the tick's detector signals become deduplicated incidents. */
export class HeartIncidents {
  /**
   * Follow one pass of the detector registry: open an incident per new problem, raise the count of a known one, and
   * resolve the ones whose detector stayed quiet long enough. A failure is reported and never breaks the tick.
   */
  trackIncidents(this: Heart, pass: DetectorPass): IncidentChange[] {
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
   * One incident change, one notification: the opening, each state change and the incident getting worse; a repeat
   * that only raises the count is no change, so it sends nothing. Only a critical incident pushes; any other is
   * recorded in the inbox as passive, never pushed. Idempotent: the notification's id derives from the
   * event's `seq`, so an event delivered again (ADR 0072) is never stored or pushed twice. Changes older than the
   * consumer's start on this database, and those a detector already told the user about itself (`TOLD_BY_DETECTOR`),
   * send nothing.
   */
  async notifyIncidentChange(this: Heart, event: IncidentChanged): Promise<void> {
    const since = this.d.db.kvGet(INCIDENT_NOTIFY_SINCE);
    if (since !== null && event.at < since) return;
    const { data } = event;
    const incident = this.incidents.get(data.incident);
    if (!incident) return;
    const told = TOLD_BY_DETECTOR[incident.detector];
    if (told === "all" || (told === "opening" && data.from === null)) return;
    const slug = incident.project === "" ? BOROS_SLUG : incident.project;
    const { title, body } = incidentNotification(incident, data);
    await this.notifier.emit("heart.problem", title, body, `/p/${slug}/board`, {
      level: incidentLevel(data.severity),
      key: `incident-change:${event.seq}`,
    });
  }
}

/**
 * Registered when the heart is built, before any producer runs (a tick, the culprit service, an operator). The first
 * time it ever runs on a database it records its start, so it reads every retained event (ADR 0072) yet tells only
 * the changes made from then on.
 */
registerHeartModule(HeartIncidents, {
  init: (heart) => {
    if (heart.d.db.kvGet(INCIDENT_NOTIFY_SINCE) === null)
      heart.d.db.kvSet(INCIDENT_NOTIFY_SINCE, heart.now().toISOString());
    heart.eventConsumers.register(INCIDENT_NOTIFY_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.notifyIncidentChange(event) : undefined,
    );
  },
});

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
