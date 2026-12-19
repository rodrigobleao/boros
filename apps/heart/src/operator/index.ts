import { randomUUID } from "node:crypto";
import type { Incident, IncidentState, Settings } from "@boros/shared";
import type { ActionRunner } from "../heart/action-tools";
import type { InspectorTool } from "../inspector/types";
import { operatorTools } from "./actions";
import {
  failedReportText,
  incidentName,
  type OperatorActed,
  type OperatorReport,
  parseOperatorReport,
  reportText,
} from "./report";
import { incidentBrief, operatorInstructions, reportAgain, runbookFor } from "./session";
import { type MechanicalRemedy, wakeDecision } from "./wake";

export { isMechanical, MECHANICAL_REMEDIES, wakeDecision } from "./wake";

/** The event log consumer that wakes the operator on an incident's opening (HEART-130). */
export const OPERATOR_WAKE_CONSUMER = "operator-wake";

/** The kv key holding when the wake-ups began on this heart's database: older openings wake nothing. */
export const OPERATOR_WAKE_SINCE = "operator-wake.since";

/** The kv prefix marking an incident the wake-up handled (`<prefix><id>`): an event delivered again does nothing. */
export const OPERATOR_HANDLED = "operator.handled.";

/** The incident change the wake-up reads, as the `incident.changed` event carries it. */
export interface WakeEvent {
  at: string;
  data: { incident: number; from: IncidentState | null; to: IncidentState };
}

/** What the operator starts: one session per incident, with its instructions, as a head with the operator role. */
export interface OperatorStart {
  id: string;
  project: string;
  title: string;
  instructions: string;
}

export interface OperatorDeps {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  now: () => Date;
  settings: () => Pick<Settings, "incidents">;
  /** The brain folder: the operator protocol and the runbooks. */
  brain: string;
  incidents: {
    get(id: number): Incident | null;
    mark(id: number, to: "mitigating" | "mitigated"): unknown;
  };
  /** The registered project an incident belongs to (a boros-wide incident: boros), or null when none is. */
  projectOf(incident: Incident): string | null;
  /** Why the kill switch or an open circuit breaker covers the project; null when nothing does. */
  hold(project: string): string | null;
  /** The shadow mode record: wraps the operator's tools so a shadow-mode call is recorded as a proposal and not run. */
  shadow?: {
    tools(incident: Pick<Incident, "id" | "detector">, tools: readonly InspectorTool[]): InspectorTool[];
  };
  /** Start the operator's session (routing role `operator`), with the given id. */
  start(spec: OperatorStart): void;
  /** One turn of the session, from the heart; resolves to the reply. */
  send(sessionId: string, text: string): Promise<{ text: string; isError: boolean }>;
  end(sessionId: string): void;
  /** The report, in the project's Boros Head chat. */
  tell(project: string, text: string): void;
  warn(line: string): void;
}

interface Run {
  incident: Incident;
  project: string;
  acted: OperatorActed[];
}

/**
 * The operator (HEART-130, ADR 0043 and 0087): an incident's opening wakes it. A mechanical type applies its remedy in
 * code and wakes nobody; any other type starts one operator session with the type's runbook, unless
 * `incidents.operator.enabled` is false (the default), the kill switch or an open circuit breaker covers its project,
 * which also refuse every tool it calls later, or an operator run of that project is in progress. A run takes at most
 * two turns. The session acts through the head's action tools, with the incident as reason,
 * and ends with a four-step report (diagnose, mitigate, fix, verify) told in the project's Boros Head chat.
 */
export class Operator {
  private readonly runs = new Map<string, Run>();
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly d: OperatorDeps) {}

  /** Records when the wake-ups began, the first time they run on this database. */
  init(): void {
    if (this.d.kv.get(OPERATOR_WAKE_SINCE) === null)
      this.d.kv.set(OPERATOR_WAKE_SINCE, this.d.now().toISOString());
  }

  /**
   * One incident change from the event log. Only an opening acts, once per incident (a kv mark, written with the
   * effect). The operator's run goes on in the background: the event log's consumer is never held by a turn.
   */
  wake(event: WakeEvent): void {
    const since = this.d.kv.get(OPERATOR_WAKE_SINCE);
    if (since !== null && event.at < since) return;
    const incident = this.d.incidents.get(event.data.incident);
    if (!incident) return;
    const handled = `${OPERATOR_HANDLED}${incident.id}`;
    const project = this.d.projectOf(incident);
    const decision = wakeDecision(event.data, incident, {
      enabled: this.d.settings().incidents.operator.enabled,
      hold: project ? this.d.hold(project) : null,
      handled: this.d.kv.get(handled) !== null,
      busy: [...this.runs.values()].some((r) => r.project === project),
    });
    if (decision.kind === "none") {
      if (event.data.from === null)
        this.d.warn(`operator: ${incidentName(incident)} wakes nobody: ${decision.why}`);
      return;
    }
    if (decision.kind === "remedy") {
      this.remedy(incident, decision.remedy);
      this.d.kv.set(handled, "remedy");
      return;
    }
    if (!project) {
      this.d.warn(`operator: ${incidentName(incident)} has no registered project to act in`);
      return;
    }
    let id: string;
    try {
      id = this.startRun(incident, project);
    } catch (e) {
      // Not retried: a routing or start failure would repeat on every delivery. The chat says why it did not run.
      const why = e instanceof Error ? e.message : String(e);
      this.d.kv.set(handled, "failed");
      this.d.warn(`operator: could not start for ${incidentName(incident)}: ${why}`);
      this.d.tell(project, failedReportText(incident, `its session could not start: ${why}`, []));
      return;
    }
    this.d.kv.set(handled, id);
    const run = this.run(id).finally(() => this.pending.delete(run));
    this.pending.add(run);
  }

  /** Waits for every operator run in progress (tests, and a stop that drains). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  /** Whether a session is an operator's run. */
  isRun(sessionId: string): boolean {
    return this.runs.has(sessionId);
  }

  /**
   * The tools of an operator session (the head's action tools for `OPERATOR_ACTIONS`, with its incident as reason);
   * null for any other session. `run` runs one head action as a head's tool call does.
   */
  toolsFor(sessionId: string, run: ActionRunner): InspectorTool[] | null {
    const known = this.runs.get(sessionId);
    if (!known) return null;
    const tools = operatorTools({
      incident: known.incident,
      run,
      hold: () => this.holdOf(known.project),
      acted: (call) => known.acted.push(call),
    });
    return this.d.shadow ? this.d.shadow.tools(known.incident, tools) : tools;
  }

  /**
   * One more operator run for an incident whose mitigation did not hold (the verifier's `again`): a new session whose
   * first message says why. Refused like any run while the operator is disabled or a hold covers the project.
   */
  again(incident: Incident, why: string): void {
    const project = this.d.projectOf(incident);
    if (!project) {
      this.d.warn(`operator: ${incidentName(incident)} has no registered project for another run`);
      return;
    }
    const held = this.holdOf(project);
    if (held !== null) {
      this.d.warn(`operator: no further run for ${incidentName(incident)}: ${held}`);
      return;
    }
    let id: string;
    try {
      id = this.startRun(incident, project);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      this.d.warn(`operator: could not start another run for ${incidentName(incident)}: ${reason}`);
      this.d.tell(project, failedReportText(incident, `its extra session could not start: ${reason}`, []));
      return;
    }
    const run = this.run(id, why).finally(() => this.pending.delete(run));
    this.pending.add(run);
  }

  /** Why the operator must stop for this project now: `enabled: false`, the kill switch or an open breaker. */
  holdOf(project: string): string | null {
    if (!this.d.settings().incidents.operator.enabled) return "incidents.operator.enabled is false";
    return this.d.hold(project);
  }

  /**
   * A mechanical type: its remedy is the producer's own code, which already acts as it raises the problem, so the
   * wake-up starts no session and changes nothing of the incident (its state, its notifications and its digest note
   * stay the incident consumers'). It only says which remedy covers it.
   */
  private remedy(incident: Incident, remedy: MechanicalRemedy): void {
    this.d.warn(`operator: ${incidentName(incident)} is mechanical, no session: ${remedy.how}`);
  }

  private startRun(incident: Incident, project: string): string {
    const id = randomUUID();
    // Known before the session starts: its tools are built as it starts.
    this.runs.set(id, { incident, project, acted: [] });
    try {
      this.d.start({
        id,
        project,
        title: `Operator: incident #${incident.id} (${runbookFor(this.d.brain, incident.detector).name})`,
        instructions: operatorInstructions(this.d.brain, incident.detector),
      });
    } catch (e) {
      this.runs.delete(id);
      throw e;
    }
    return id;
  }

  /**
   * The run's turns: the incident, then its report, asked once more when the reply holds none; at most two turns, then
   * it is told and ended.
   */
  private async run(id: string, why?: string): Promise<void> {
    const known = this.runs.get(id);
    if (!known) return;
    const { incident, project, acted } = known;
    try {
      let reply = await this.d.send(
        id,
        why === undefined ? incidentBrief(incident) : `${why}\n\n${incidentBrief(incident)}`,
      );
      let parsed = parseOperatorReport(reply.text);
      if (!parsed.ok && !reply.isError) {
        reply = await this.d.send(id, reportAgain(parsed.why));
        parsed = parseOperatorReport(reply.text);
      }
      if (!parsed.ok) {
        this.d.tell(project, failedReportText(incident, parsed.why, acted));
        return;
      }
      this.settle(incident, parsed.report, acted.length > 0);
      this.d.tell(project, reportText(incident, parsed.report, acted));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.warn(`operator: the run for ${incidentName(incident)} failed: ${why}`);
      this.d.tell(project, failedReportText(incident, `its run failed: ${why}`, acted));
    } finally {
      this.runs.delete(id);
      this.d.end(id);
    }
  }

  /** A verified mitigation makes the incident mitigated; an action without one, mitigating. Resolving stays the quiet check's. */
  private settle(incident: Incident, report: OperatorReport, acted: boolean): void {
    const now = this.d.incidents.get(incident.id);
    if (!now || now.state === "resolved") return;
    if (report.verified && now.state !== "mitigated") this.d.incidents.mark(incident.id, "mitigated");
    else if (!report.verified && acted && now.state === "open")
      this.d.incidents.mark(incident.id, "mitigating");
  }
}
