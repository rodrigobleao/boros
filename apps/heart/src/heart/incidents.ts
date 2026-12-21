import {
  BOROS_SLUG,
  type EventName,
  type Incident,
  type LoggedEvent,
  SIGNAL_SEVERITIES,
  type SignalSeverity,
} from "@boros/shared";
import { z } from "zod";
import type { DetectorPass } from "../detectors";
import type { Heart } from "../heart";
import {
  githubIncidentIssues,
  type IncidentChange,
  IncidentFollowUp,
  type IncidentIssues,
} from "../incidents";
import { titleOf } from "../incidents/follow-up";
import { postmortemReasons, postmortemRequest } from "../incidents/postmortem";
import { formatWhen, notice } from "../notifications/format";
import { incidentLevel } from "../notifications/route";
import { CULPRIT_DETECTOR } from "../update/culprit";
import { sameAlertCause } from "./problems";
import { registerHeartModule } from "./registry";
import { RELEASE_LAG_DETECTOR, RELEASE_LAG_EVENT } from "./release-lag";
import { SPEND_ALARM_TITLE, SPEND_ESCALATED_TITLE } from "./spend-alarm";
import { MACHINE_PROBLEM_EVERY_MS } from "./support";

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
 * The incidents' detector of the heart's own problems (`reportProblem`, boros#1070): one incident per cause, keyed by
 * the same hash that files its FIX card once (`problem.filed.<key>`), so the notifications, the issue and the card
 * share one deduplication.
 */
export const HEART_PROBLEM_DETECTOR = "heart-problem";

/** The event log consumer that keeps a heart problem's issue (its FIX card) told of the incident's changes. */
export const PROBLEM_ISSUE_CONSUMER = "heart-problem-issues";

/** Where each heart's problem incidents keep their issue; GitHub by default, tests replace it (`useProblemIssues`). */
const problemIssueSources = new WeakMap<Heart, () => IncidentIssues | null>();
const problemFollowUps = new WeakMap<Heart, IncidentFollowUp>();

/** Make the heart's problem incidents keep their issues in `issues` (tests: MemoryIncidentIssues). */
export function useProblemIssues(heart: Heart, issues: () => IncidentIssues | null): void {
  problemIssueSources.set(heart, issues);
  problemFollowUps.delete(heart);
}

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
  /**
   * How far back before an incident's opening (not a later change) a stored alert still tells it, when the producer
   * holds a repeat of the same alert back for a while (FIX-224's hour); `OWN_ALERT_WINDOW_MS` when absent.
   */
  heldFor?: number;
  /**
   * Whether a stored alert with one of those titles, given its body, is this incident's. For a producer whose
   * different problems share a title (a heart problem's `Problem in <where>`, one per cause in that place); absent,
   * the title alone tells.
   */
  tells?: (incident: Incident, body: string) => boolean;
}

/**
 * The alerts producers send on their own for a problem that is also an incident (ADR 0096). Such an alert, stored
 * around the change (`OWN_ALERT_WINDOW_MS`), is that change's one notification, and the consumer sends no other. It
 * is looked up, never assumed: when the producer's alert was held back or never sent, the consumer tells the change.
 */
export const OWN_ALERTS: Readonly<Record<string, OwnAlert>> = {
  // A heart problem's `Problem in <where>` alert (`reportProblem`, boros#1070), held back for an hour per cause:
  // every cause in the same place has that title, so the alert is the incident's only when its body is of its cause.
  [HEART_PROBLEM_DETECTOR]: {
    event: "heart.problem",
    titles: (i) => [titleOf(i)],
    heldFor: MACHINE_PROBLEM_EVERY_MS,
    tells: (i, body) => {
      const mine = i.evidence.facts.body;
      return typeof mine === "string" && sameAlertCause(body, mine);
    },
  },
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
   * recorded in the inbox as passive, never pushed; the resolution of one a push reached is pushed too, whatever
   * severity it ended with (`pushedToUser`, ADR 0116). Idempotent: the notification's id derives from the
   * event's `seq`, so an event delivered again (ADR 0072) is never stored or pushed twice. Changes older than the
   * consumer's start on this database send nothing, and neither does a change its producer told by itself: an
   * incident of `TOLD_ELSEWHERE`, or a problem raised (opened, worse, open again) whose own alert is stored
   * (`OWN_ALERTS`). An opening whose producer held its alert back as a repeat (`heldFor`) is told by the same alert
   * stored within that time, unless an earlier incident of the same problem ended after it: then the alert told that
   * one, and the consumer tells this opening. A heart problem's alert counts only when it is of the incident's own
   * cause (`OwnAlert.tells`): another cause's alert in the same place has the same title and tells nothing of it.
   */
  async notifyIncidentChange(this: Heart, event: IncidentChanged): Promise<void> {
    const since = this.d.db.kvGet(INCIDENT_NOTIFY_SINCE);
    if (since !== null && event.at < since) return;
    const { data } = event;
    const incident = this.incidents.get(data.incident);
    if (!incident || TOLD_ELSEWHERE.has(incident.detector)) return;
    const raised = data.from === null || data.from === data.to || data.to === "open";
    const own = OWN_ALERTS[incident.detector];
    if (own && raised) {
      // A producer may store its alert a few promise turns after it raised the problem (reportProblem): read after.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const at = Date.parse(event.at);
      const back = data.from === null && own.heldFor ? own.heldFor : OWN_ALERT_WINDOW_MS;
      const ended = data.from === null ? this.endedBefore(incident) : null;
      const start = Math.max(at - back, ended === null ? Number.NEGATIVE_INFINITY : Date.parse(ended));
      if (this.ownAlertStored(own, incident, new Date(start), new Date(at + OWN_ALERT_WINDOW_MS))) return;
    }
    const slug = incident.project === "" ? BOROS_SLUG : incident.project;
    const { title, body } = incidentNotification(incident, data, new Date(event.at));
    // A resolution is pushed only when a push of this incident reached the user (ADR 0116): a quiet one resolves
    // quietly, in the inbox, whatever severity it ends with.
    const resolving = data.from !== null && data.from !== data.to && data.to === "resolved";
    const level = resolving
      ? (await this.pushedToUser(incident, new Date(event.at)))
        ? "time_sensitive"
        : "passive"
      : incidentLevel(data.severity);
    await this.notifier.emit("heart.problem", title, body, `/p/${slug}/board`, {
      level,
      key: `incident-change:${event.seq}`,
    });
  }

  /**
   * Whether a push about this incident reached a device since it opened: its opening, worsening or mitigation sent by
   * the consumer, or its producer's own alert. Read from the stored notifications (`Notifier.sent` with `pushed`: routed
   * to push, with no record of a failed delivery), so an incident pushed by a release before the resolutions followed
   * this rule, one whose severity fell since, and an alert held back as passive or never delivered are each told
   * apart from the history itself.
   */
  async pushedToUser(this: Heart, incident: Incident, at: Date): Promise<boolean> {
    const name = titleOf(incident);
    const titles = [
      `Incident mitigated: ${name}`,
      ...SIGNAL_SEVERITIES.flatMap((s) => [`Incident (${s}): ${name}`, `Incident worse (${s}): ${name}`]),
    ];
    const own = OWN_ALERTS[incident.detector];
    const from = new Date(Date.parse(incident.openedAt) - (own?.heldFor ?? OWN_ALERT_WINDOW_MS));
    const ended = this.endedBefore(incident);
    const since = ended === null ? from : new Date(Math.max(from.getTime(), Date.parse(ended)));
    const to = new Date(at.getTime() + OWN_ALERT_WINDOW_MS);
    if (
      this.notifier.sent("heart.problem", titles, new Date(Date.parse(incident.openedAt)), to, {
        pushed: true,
      })
    )
      return true;
    if (!own) return false;
    const alerts = own.titles(incident);
    if (!own.tells) return this.notifier.sent(own.event, alerts, since, to, { pushed: true });
    const { tells } = own;
    return this.notifier
      .sentBodies(own.event, alerts, since, to, { pushed: true })
      .some((b) => tells(incident, b));
  }

  /**
   * Whether the producer's own alert of this incident was stored between two moments, both included: by its event
   * and title, and by its body too when the producer's problems share a title (`OwnAlert.tells`).
   */
  ownAlertStored(this: Heart, own: OwnAlert, incident: Incident, from: Date, to: Date): boolean {
    const titles = own.titles(incident);
    const { tells } = own;
    if (!tells) return this.notifier.sent(own.event, titles, from, to);
    return this.notifier.sentBodies(own.event, titles, from, to).some((body) => tells(incident, body));
  }

  /** When the latest earlier incident of the same problem (detector and key) was resolved; null when none was. */
  endedBefore(this: Heart, incident: Incident): string | null {
    const row = this.d.db.get<{ at: string | null }>(
      "SELECT MAX(resolved_at) AS at FROM incidents WHERE detector = ? AND dedup_key = ? AND id < ?",
      incident.detector,
      incident.key,
      incident.id,
    );
    return row?.at ?? null;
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
   * The incident-issue service of the heart's own problems (HEART-158's): one issue per incident on the repository the
   * heart runs from, which becomes the problem's FIX card (`fileProblem`).
   */
  problemIssues(this: Heart): IncidentFollowUp {
    const known = problemFollowUps.get(this);
    if (known) return known;
    const github = this.d.github;
    const fallback = github ? githubIncidentIssues(github) : null;
    const followUp = new IncidentFollowUp({
      db: this.d.db,
      now: () => this.now(),
      issues: () => problemIssueSources.get(this)?.() ?? fallback,
      repoOf: (project) => (project === BOROS_SLUG ? (this.problemHome()?.repo.github ?? null) : null),
      warn: (line) => this.d.log?.warn(line),
    });
    problemFollowUps.set(this, followUp);
    return followUp;
  }

  /**
   * A heart problem's incident changed after its opening: when its issue became the problem's FIX card, the change is
   * commented there (`IncidentFollowUp.changed`, which never throws). The opening's issue is the FIX card's own, filed
   * by `fileProblem`; a problem with no FIX card keeps no issue.
   */
  async followProblemIssue(this: Heart, event: IncidentChanged): Promise<void> {
    const { data } = event;
    if (data.detector !== HEART_PROBLEM_DETECTOR || data.from === null) return;
    const followUp = this.problemIssues();
    if (!followUp.cardOf(data.incident)) return;
    const incident = this.incidents.get(data.incident);
    if (incident) await followUp.changed({ incident, from: data.from, to: data.to });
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
    heart.eventConsumers.register(PROBLEM_ISSUE_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.followProblemIssue(event) : undefined,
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
  /** The moment the text is told relative to: the change's own time, from the heart's clock. */
  now: Date = new Date(),
): { title: string; body: string } {
  const name = titleOf(incident);
  const times = `${change.count} occurrence${change.count === 1 ? "" : "s"}`;
  if (change.from === null)
    return { title: `Incident (${change.severity}): ${name}`, body: notice(name, incident.summary).body };
  if (change.from === change.to)
    return {
      title: `Incident worse (${change.severity}): ${name}`,
      body: notice(name, incident.summary, `${times} so far.`).body,
    };
  if (change.to === "resolved")
    return {
      title: `Incident resolved: ${name}`,
      body: notice(
        `It has been quiet since ${formatWhen(incident.quietSince ?? incident.lastSeenAt, { now })}.`,
        `${times} in all.`,
      ).body,
    };
  return {
    title: `Incident ${change.to}: ${name}`,
    body: notice(name, incident.summary, `${times} so far.`).body,
  };
}
