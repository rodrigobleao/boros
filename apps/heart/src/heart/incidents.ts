import {
  BOROS_SLUG,
  type EventName,
  type Incident,
  type LoggedEvent,
  type SignalSeverity,
} from "@boros/shared";
import { z } from "zod";
import type { DetectorPass } from "../detectors";
import type { Heart } from "../heart";
import type { IncidentChange } from "../incidents";
import { titleOf } from "../incidents/follow-up";
import { postmortemReasons, postmortemRequest } from "../incidents/postmortem";
import { incidentLevel } from "../notifications/route";
import { CULPRIT_DETECTOR } from "../update/culprit";
import { registerHeartModule } from "./registry";
import { RELEASE_LAG_DETECTOR, RELEASE_LAG_EVENT } from "./release-lag";
import { SPEND_ALARM_TITLE, SPEND_ESCALATED_TITLE } from "./spend-alarm";

/** The event log consumer that notifies incidents (HEART-183). */
export const INCIDENT_NOTIFY_CONSUMER = "incident-notifications";

/**
 * The kv key holding when the incident notifications began on this heart's database: changes recorded before were
 * made by a release without them, and are never told (ADR 0096).
 */
export const INCIDENT_NOTIFY_SINCE = "incident-notifications.since";

/** The event log consumer that asks the head for a postmortem of a resolved incident that needs one (boros#1238). */
export const INCIDENT_POSTMORTEM_CONSUMER = "incident-postmortems";

/** The kv key holding when the postmortem requests began on this heart's database: older resolutions ask nothing. */
export const INCIDENT_POSTMORTEM_SINCE = "incident-postmortems.since";

/** The kv prefix marking an incident whose postmortem was requested, so it is asked once (`<prefix><id>`). */
export const POSTMORTEM_REQUESTED = "incident.postmortem.";

/**
 * The kv prefix of a postmortem request not yet handed to a head (`<prefix><id>`, value `{ project, note }`): it
 * survives a restart until its project's current head takes it at its next turn (`takePostmortemRequests`).
 */
export const POSTMORTEM_PENDING = "incident.postmortem-pending.";

const PendingPostmortem = z.object({ project: z.string(), note: z.string() });

/**
 * Detectors whose incident is told wholly by their own notification (ADR 0096): the culprit of a broken release keeps
 * the one passive `card.handoff` that ADR 0082 gives it, so none of its incident's changes is told again.
 */
export const TOLD_ELSEWHERE: ReadonlySet<string> = new Set([CULPRIT_DETECTOR]);

/** The alert a detector's producer sends by itself when its problem starts or gets worse. */
export interface OwnAlert {
  event: EventName;
  /** The titles that alert may have, for this incident. */
  titles: (incident: Incident) => string[];
}

/**
 * The alerts producers send on their own for a problem that is also an incident (ADR 0096). Such an alert, stored
 * around the change (`OWN_ALERT_WINDOW_MS`), is that change's one notification, and the consumer sends no other. It
 * is looked up, never assumed: when the producer's alert was held back or never sent, the consumer tells the change.
 */
export const OWN_ALERTS: Readonly<Record<string, OwnAlert>> = {
  "spend-rate": { event: "heart.problem", titles: () => [SPEND_ALARM_TITLE, SPEND_ESCALATED_TITLE] },
  breakers: { event: "breaker.opened", titles: (i) => [`${i.key}: circuit breaker opened`] },
  [RELEASE_LAG_DETECTOR]: { event: RELEASE_LAG_EVENT, titles: (i) => [`boros is behind release ${i.key}`] },
  idle: { event: "heart.problem", titles: (i) => [`Problem in the idle anomaly check of ${i.project}`] },
  "waiting-on-human": {
    event: "heart.problem",
    titles: (i) => [`Problem in the waiting-on-human detector of ${i.project}`],
  },
};

/**
 * How far from an incident change a producer's own alert still tells it: producers alert in the tick that raises the
 * problem, or (the circuit breaker) a tick before it; a restart in between only costs a second notification.
 */
export const OWN_ALERT_WINDOW_MS = 2 * 60_000;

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
   * consumer's start on this database send nothing, and neither does a change its producer told by itself: an
   * incident of `TOLD_ELSEWHERE`, or a problem raised (opened, worse, open again) whose own alert is stored
   * (`OWN_ALERTS`).
   */
  async notifyIncidentChange(this: Heart, event: IncidentChanged): Promise<void> {
    const since = this.d.db.kvGet(INCIDENT_NOTIFY_SINCE);
    if (since !== null && event.at < since) return;
    const { data } = event;
    const incident = this.incidents.get(data.incident);
    if (!incident || TOLD_ELSEWHERE.has(incident.detector)) return;
    const own = OWN_ALERTS[incident.detector];
    if (own && (data.from === null || data.from === data.to || data.to === "open")) {
      // A producer may store its alert a few promise turns after it raised the problem (reportProblem): read after.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const at = Date.parse(event.at);
      const window = [new Date(at - OWN_ALERT_WINDOW_MS), new Date(at + OWN_ALERT_WINDOW_MS)] as const;
      if (this.notifier.sent(own.event, own.titles(incident), ...window)) return;
    }
    const slug = incident.project === "" ? BOROS_SLUG : incident.project;
    const { title, body } = incidentNotification(incident, data);
    await this.notifier.emit("heart.problem", title, body, `/p/${slug}/board`, {
      level: incidentLevel(data.severity),
      key: `incident-change:${event.seq}`,
    });
  }

  /**
   * A resolved incident that meets the postmortem rule (`postmortemReasons`: it was critical at any time, lost data,
   * lasted over an hour, or the user found it first) asks its project's head for a postmortem, once. The consumer
   * only writes the database: a kv mark per incident, so an event delivered again (ADR 0072) asks nothing more, and
   * the pending request, in one transaction, so neither is stored without the other. The request then waits in the
   * database, across restarts, until the project's current head takes it (`takePostmortemRequests`). Resolutions
   * recorded before the requests began on this database ask nothing.
   */
  requestPostmortem(this: Heart, event: IncidentChanged): void {
    if (event.data.to !== "resolved" || event.data.from === "resolved") return;
    const since = this.d.db.kvGet(INCIDENT_POSTMORTEM_SINCE);
    if (since !== null && event.at < since) return;
    const incident = this.incidents.get(event.data.incident);
    if (!incident) return;
    const key = `${POSTMORTEM_REQUESTED}${incident.id}`;
    if (this.d.db.kvGet(key) !== null) return;
    const reasons = postmortemReasons(incident, new Date(event.at));
    if (reasons.length === 0) return;
    const project = incident.project === "" ? BOROS_SLUG : incident.project;
    const note = postmortemRequest(incident, titleOf(incident), reasons);
    this.d.db.tx(() => {
      this.d.db.kvSet(`${POSTMORTEM_PENDING}${incident.id}`, JSON.stringify({ project, note }));
      this.d.db.kvSet(key, event.at);
    });
  }

  /**
   * The postmortem requests waiting for `project`'s head, taken out of the database: each is kept in the head's chat
   * history and removed from the pending ones in one transaction, so it reaches the head once. A stored row that does
   * not parse stays where it is and is never handed out.
   */
  takePostmortemRequests(this: Heart, project: string, sessionId: string): string[] {
    const rows = this.d.db.all<{ key: string; value: string }>(
      "SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key",
      POSTMORTEM_PENDING,
      `${POSTMORTEM_PENDING}\uffff`,
    );
    const mine = rows.flatMap((row) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.value);
      } catch (e) {
        console.error(
          `postmortem request ${row.key} is not JSON: ${e instanceof Error ? e.message : String(e)}`,
        );
        return [];
      }
      const pending = PendingPostmortem.safeParse(parsed);
      return pending.success && pending.data.project === project
        ? [{ key: row.key, note: pending.data.note }]
        : [];
    });
    if (mine.length === 0) return [];
    this.d.db.tx(() => {
      for (const { key, note } of mine) {
        this.sessionMessage(project, sessionId, note);
        this.d.db.run("DELETE FROM kv WHERE key = ?", key);
      }
    });
    return mine.map((m) => m.note);
  }

  /**
   * A producer's own alert that is its incident's opening notification (ADR 0096; the spend alarm): sent at the
   * incident's level, whatever `heart.problem` is set to, and never while that incident is open, when the problem
   * only repeats. The consumer finds it stored (`OWN_ALERTS`) and sends no second one.
   */
  tellOpening(
    this: Heart,
    of: { detector: string; key: string; severity: SignalSeverity },
    title: string,
    body: string,
  ): void {
    if (this.incidents.open().some((i) => i.detector === of.detector && i.key === of.key)) {
      this.d.log?.warn(`${of.detector}:${of.key} repeats while its incident is open, not notified: ${title}`);
      return;
    }
    void this.notifier
      .emit("heart.problem", title, body, undefined, { level: incidentLevel(of.severity) })
      .catch((e: unknown) => this.d.log?.warn(`the alert of ${of.detector}:${of.key}: ${String(e)}`));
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
    if (heart.d.db.kvGet(INCIDENT_POSTMORTEM_SINCE) === null)
      heart.d.db.kvSet(INCIDENT_POSTMORTEM_SINCE, heart.now().toISOString());
    heart.eventConsumers.register(INCIDENT_NOTIFY_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.notifyIncidentChange(event) : undefined,
    );
    heart.eventConsumers.register(INCIDENT_POSTMORTEM_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.requestPostmortem(event) : undefined,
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
