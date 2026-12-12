import {
  EventSubject,
  type Incident,
  IncidentState,
  type OpenSignal,
  SIGNAL_SEVERITIES,
  type Signal,
  type SignalEvidence,
} from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import type { DetectorPass } from "../detectors";
import type { EventLog } from "../events/log";

export interface IncidentsDeps {
  db: Db;
  events: EventLog;
  now: () => Date;
  /** Minutes an incident's detector must stay quiet before it is resolved (`incidents.quietMinutes`). */
  quietMinutes: () => number;
}

/** A state change of an incident, as recorded in the event log. */
export interface IncidentChange {
  incident: Incident;
  from: IncidentState | null;
  to: IncidentState;
}

const Row = z.object({
  id: z.number().int(),
  detector: z.string(),
  dedup_key: z.string(),
  project: z.string(),
  card: z.string().nullable(),
  severity: z.enum(SIGNAL_SEVERITIES),
  summary: z.string(),
  evidence: z.string(),
  state: IncidentState,
  count: z.number().int(),
  opened_at: z.string(),
  last_seen_at: z.string(),
  quiet_since: z.string().nullable(),
  resolved_at: z.string().nullable(),
});

const Evidence = z.object({
  events: z.array(z.number()),
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

/** A problem reported once, not seen by a detector: a heart problem (HEART-158). */
export type ReportedProblem = Omit<Signal, "quiet">;

/** What reporting a problem did: the incident it is, and the state change when it opened or reopened one. */
export interface Reported {
  incident: Incident;
  change: IncidentChange | null;
}

/** Which states an operator may move an incident to, from which (resolving is the quiet check's alone). */
const MOVES: Record<"mitigating" | "mitigated", readonly IncidentState[]> = {
  mitigating: ["open"],
  mitigated: ["open", "mitigating"],
};

/**
 * Incidents (HEART-98): one open problem is one incident. A detector's signal opens one, deduplicated by its detector
 * and key. The problem occurring again after it went quiet, while the incident is not resolved, raises its count
 * instead (and reopens a mitigated one, whose mitigation did not hold). The incident's quiet time starts only when the
 * registry clears its signal (its quiet check held), and it is resolved only once that lasted `quietMinutes`. Every
 * state change is an `incident.changed` event, written in the same transaction as the change.
 *
 * The registry keeps its signals in memory, the incidents in the database: after a restart the new registry raises a
 * problem that never went away again, which is the same occurrence (no count). An incident whose signal no registry of
 * this process holds, and that was not quiet before the restart, is never taken as quiet: it waits for its detector
 * to raise the problem again and clear it.
 */
export class Incidents {
  constructor(private readonly d: IncidentsDeps) {}

  /**
   * Follow one pass of the detector registry. `open` is every signal the registry holds after the pass. Returns the
   * state changes it made.
   */
  follow(pass: DetectorPass, open: readonly OpenSignal[]): IncidentChange[] {
    const at = this.d.now();
    const now = at.toISOString();
    const quietMs = this.d.quietMinutes() * 60_000;
    return this.d.db.tx(() => {
      const changes: IncidentChange[] = [];
      const raised = new Set(pass.raised.map(id));
      for (const signal of pass.raised) {
        const found = this.openOf(signal.detector, signal.key);
        if (!found) {
          changes.push(this.create(signal, now));
          continue;
        }
        // Only a problem that had gone quiet occurs again; one raised again by a restarted registry never went away.
        const again = found.quietSince !== null;
        const state = again && found.state === "mitigated" ? "open" : found.state;
        this.d.db.run(
          `UPDATE incidents SET count = count + ?, severity = ?, summary = ?, evidence = ?, last_seen_at = ?,
             quiet_since = NULL, state = ? WHERE id = ?`,
          again ? 1 : 0,
          signal.severity,
          signal.summary,
          JSON.stringify(signal.evidence),
          now,
          state,
          found.id,
        );
        if (state !== found.state) changes.push(this.changed(found.id, found.state, state));
      }
      for (const signal of open) {
        if (raised.has(id(signal))) continue;
        this.d.db.run(
          `UPDATE incidents SET severity = ?, summary = ?, evidence = ?, last_seen_at = ?, quiet_since = NULL
             WHERE detector = ? AND dedup_key = ? AND state <> 'resolved'`,
          signal.severity,
          signal.summary,
          JSON.stringify(signal.evidence),
          signal.seenAt,
          signal.detector,
          signal.key,
        );
      }
      // The registry cleared these signals because their quiet check held: their incidents' quiet time starts.
      for (const signal of pass.cleared)
        this.d.db.run(
          `UPDATE incidents SET quiet_since = COALESCE(quiet_since, ?)
             WHERE detector = ? AND dedup_key = ? AND state <> 'resolved'`,
          now,
          signal.detector,
          signal.key,
        );
      for (const incident of this.open()) {
        if (incident.quietSince === null) continue;
        if (at.getTime() - Date.parse(incident.quietSince) < quietMs) continue;
        this.d.db.run(
          "UPDATE incidents SET state = 'resolved', resolved_at = ? WHERE id = ?",
          now,
          incident.id,
        );
        changes.push(this.changed(incident.id, incident.state, "resolved"));
      }
      return changes;
    });
  }

  /**
   * A problem that happens once rather than holding (a heart problem, HEART-158): it opens an incident, or raises the
   * count of the open one with the same detector and key (and reopens it when mitigated). Its quiet time starts at
   * once, again at every occurrence: `follow` resolves it once it did not occur for `quietMinutes`.
   */
  report(problem: ReportedProblem): Reported {
    const now = this.d.now().toISOString();
    return this.d.db.tx(() => {
      const found = this.openOf(problem.detector, problem.key);
      if (!found) {
        const change = this.create({ ...problem, openedAt: now, seenAt: now }, now);
        this.d.db.run("UPDATE incidents SET quiet_since = ? WHERE id = ?", now, change.incident.id);
        return { incident: this.must(change.incident.id), change };
      }
      const state = found.state === "mitigated" ? "open" : found.state;
      this.d.db.run(
        `UPDATE incidents SET count = count + 1, severity = ?, summary = ?, evidence = ?, last_seen_at = ?,
           quiet_since = ?, state = ? WHERE id = ?`,
        problem.severity,
        problem.summary,
        JSON.stringify(problem.evidence),
        now,
        now,
        state,
        found.id,
      );
      const change = state !== found.state ? this.changed(found.id, found.state, state) : null;
      return { incident: this.must(found.id), change };
    });
  }

  /** Move an incident to `mitigating` or `mitigated`; throws when it is not in a state that allows it. */
  mark(incidentId: number, to: "mitigating" | "mitigated"): IncidentChange {
    return this.d.db.tx(() => {
      const incident = this.get(incidentId);
      if (!incident) throw new Error(`incident ${incidentId} does not exist`);
      if (!MOVES[to].includes(incident.state))
        throw new Error(`incident ${incidentId} is ${incident.state}: it cannot become ${to}`);
      this.d.db.run("UPDATE incidents SET state = ? WHERE id = ?", to, incidentId);
      return this.changed(incidentId, incident.state, to);
    });
  }

  /** Every incident not resolved, oldest first. */
  open(): Incident[] {
    return this.d.db
      .all<unknown>("SELECT * FROM incidents WHERE state <> 'resolved' ORDER BY id")
      .map((r) => toIncident(Row.parse(r)));
  }

  get(incidentId: number): Incident | null {
    const row = this.d.db.get<unknown>("SELECT * FROM incidents WHERE id = ?", incidentId);
    return row ? toIncident(Row.parse(row)) : null;
  }

  private must(incidentId: number): Incident {
    const incident = this.get(incidentId);
    if (!incident) throw new Error(`incident ${incidentId} does not exist`);
    return incident;
  }

  private openOf(detector: string, key: string): Incident | null {
    const row = this.d.db.get<unknown>(
      "SELECT * FROM incidents WHERE detector = ? AND dedup_key = ? AND state <> 'resolved'",
      detector,
      key,
    );
    return row ? toIncident(Row.parse(row)) : null;
  }

  private create(signal: OpenSignal, now: string): IncidentChange {
    const row = this.d.db.get<{ id: number }>(
      `INSERT INTO incidents(detector, dedup_key, project, card, severity, summary, evidence, state, count, opened_at,
         last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?) RETURNING id`,
      signal.detector,
      signal.key,
      signal.project,
      signal.card,
      signal.severity,
      signal.summary,
      JSON.stringify(signal.evidence),
      now,
      now,
    );
    if (!row) throw new Error(`could not store the incident of ${signal.detector}:${signal.key}`);
    return this.changed(row.id, null, "open");
  }

  /** Record a state change in the event log, inside the caller's transaction. */
  private changed(incidentId: number, from: IncidentState | null, to: IncidentState): IncidentChange {
    const incident = this.get(incidentId);
    if (!incident) throw new Error(`incident ${incidentId} does not exist`);
    this.d.events.append({
      kind: "incident.changed",
      project: incident.project,
      // A signal may name a card by a form the event log does not take: the incident row keeps it then.
      card: EventSubject.shape.card.safeParse(incident.card).success ? incident.card : null,
      actor: "heart",
      data: {
        incident: incident.id,
        detector: incident.detector,
        from,
        to,
        severity: incident.severity,
        count: incident.count,
      },
    });
    return { incident, from, to };
  }
}

function id(s: { detector: string; key: string }): string {
  return `${s.detector}\u0000${s.key}`;
}

function toIncident(r: z.infer<typeof Row>): Incident {
  const evidence: SignalEvidence = Evidence.parse(JSON.parse(r.evidence));
  return {
    id: r.id,
    detector: r.detector,
    key: r.dedup_key,
    project: r.project,
    card: r.card,
    severity: r.severity,
    summary: r.summary,
    evidence,
    state: r.state,
    count: r.count,
    openedAt: r.opened_at,
    lastSeenAt: r.last_seen_at,
    quietSince: r.quiet_since,
    resolvedAt: r.resolved_at,
  };
}
