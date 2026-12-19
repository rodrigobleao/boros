import { randomUUID } from "node:crypto";
import type { Incident, IncidentState, Settings } from "@boros/shared";
import type { ActionRunner } from "../heart/action-tools";
import type { InspectorTool } from "../inspector/types";
import { operatorTools } from "./actions";
import type { OperatorBudget } from "./budget";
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
  send(sessionId: string, text: string): Promise<{ text: string; isError: boolean; tokens?: number }>;
  end(sessionId: string): void;
  /** The report, in the project's Boros Head chat. */
  tell(project: string, text: string): void;
  warn(line: string): void;
}

interface Run {
  incident: Incident;
  project: string;
  acted: OperatorActed[];
  /** The session's tokens charged to the budget so far: a turn reports the session's total. */
  charged: number;
}

/** What the operator needs of its budget (boros#1455). */
export type OperatorBudgetPort = Pick<
  OperatorBudget,
  "admit" | "hold" | "charge" | "drop" | "view" | "refresh"
>;

/**
 * The operator (HEART-130, ADR 0043 and 0087): an incident's opening wakes it. A mechanical type applies its remedy in
 * code and wakes nobody; any other type starts one operator session with the type's runbook, unless
 * `incidents.operator.enabled` is false (the default), the kill switch or an open circuit breaker covers its project,
 * which also refuse every action tool it calls later (its read-only inspector tools stay), or an operator run of that
 * project is in progress. A run takes at most two turns, the second only while the budget has room for it. The session acts through the head's action tools, with the incident as reason,
 * and ends with a four-step report (diagnose, mitigate, fix, verify) told in the project's Boros Head chat.
 *
 * With a budget (boros#1455, `useBudget`), an incident that would start a session is admitted by it first: past the
 * turn or token budget, or at the quota guard for an incident that does not stop the flow, it waits in the budget's
 * queue and `drain`, called on every tick, starts it once there is room, most severe first: a new incident never takes a
 * room an incident already waiting ahead of it could use. Every turn sent is charged as it is sent.
 */
export class Operator {
  private readonly runs = new Map<string, Run>();
  private readonly pending = new Set<Promise<void>>();
  private budget: OperatorBudgetPort | null = null;
  /** Why a queued incident gets another run (the verifier's `again`); a plain wake-up has none. In memory only. */
  private readonly againWhy = new Map<number, string>();

  constructor(private readonly d: OperatorDeps) {}

  /** Gives the operator its budget; the heart module that builds it calls this once, as the heart is built. */
  useBudget(budget: OperatorBudgetPort): void {
    this.budget = budget;
  }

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
    // The incidents already waiting are ranked by the severity they have now (one may have risen since it was queued)
    // before this one is weighed against them.
    this.refreshQueue();
    const admission = this.budget?.admit(incident);
    if (admission?.kind === "queued") {
      // Not marked handled: `drain` starts it once the budget has room. A room an incident queued ahead of it can take
      // goes to that one now, in the queue's order (boros#1455).
      this.d.warn(`operator: ${incidentName(incident)} waits for the operator's budget: ${admission.why}`);
      if (admission.ahead) this.drain();
      return;
    }
    this.open(incident, project);
  }

  /**
   * The incidents waiting for the budget (boros#1455), on every tick: each one the budget admits now starts its run,
   * most severe first by the severity the incident has now, the oldest among equals. One that was resolved meanwhile is
   * forgotten; one whose project is held or busy, or that the budget still holds, keeps waiting.
   */
  drain(): void {
    const budget = this.budget;
    if (!budget) return;
    // In the queue's order once each waiting incident has its current severity: most severe, then the oldest.
    const waiting = this.refreshQueue();
    for (const incident of waiting) {
      if (budget.hold(incident) !== null) continue;
      const project = this.d.projectOf(incident);
      if (!project) {
        budget.drop(incident.id);
        this.d.warn(`operator: ${incidentName(incident)} has no registered project to act in`);
        continue;
      }
      if (this.holdOf(project) !== null || [...this.runs.values()].some((r) => r.project === project))
        continue;
      budget.drop(incident.id);
      const why = this.againWhy.get(incident.id);
      this.againWhy.delete(incident.id);
      // Its first turn is charged as it is sent, before the next waiting incident is looked at.
      this.open(incident, project, why);
    }
  }

  /**
   * The waiting incidents as they are now, in the queue's order: each takes its current severity (its place among
   * equals is when it was queued), and one resolved or gone meanwhile is forgotten.
   */
  private refreshQueue(): Incident[] {
    const budget = this.budget;
    if (!budget) return [];
    for (const w of budget.view().queued) {
      const incident = this.d.incidents.get(w.incident);
      if (!incident || incident.state === "resolved") {
        budget.drop(w.incident);
        this.againWhy.delete(w.incident);
      } else budget.refresh(incident);
    }
    const waiting: Incident[] = [];
    for (const w of budget.view().queued) {
      const incident = this.d.incidents.get(w.incident);
      if (incident) waiting.push(incident);
    }
    return waiting;
  }

  /** Starts an incident's run, marked handled with its session; a start that fails is told and not retried. */
  private open(incident: Incident, project: string, why?: string): void {
    const handled = `${OPERATOR_HANDLED}${incident.id}`;
    let id: string;
    try {
      id = this.startRun(incident, project);
    } catch (e) {
      // Not retried: a routing or start failure would repeat on every delivery. The chat says why it did not run.
      const reason = e instanceof Error ? e.message : String(e);
      this.d.kv.set(handled, "failed");
      this.d.warn(`operator: could not start for ${incidentName(incident)}: ${reason}`);
      this.d.tell(project, failedReportText(incident, `its session could not start: ${reason}`, []));
      return;
    }
    this.d.kv.set(handled, id);
    const run = this.run(id, why).finally(() => this.pending.delete(run));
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
    this.refreshQueue();
    const admission = this.budget?.admit(incident);
    if (admission?.kind === "queued") {
      this.againWhy.set(incident.id, why);
      this.d.warn(`operator: the further run for ${incidentName(incident)} waits: ${admission.why}`);
      if (admission.ahead) this.drain();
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
    this.runs.set(id, { incident, project, acted: [], charged: 0 });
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
      let reply = await this.turn(
        id,
        known,
        why === undefined ? incidentBrief(incident) : `${why}\n\n${incidentBrief(incident)}`,
      );
      let parsed = parseOperatorReport(reply.text);
      if (!parsed.ok && !reply.isError) {
        // The follow-up is a turn like any other: past the budget it is not sent, and the run ends without a report.
        const room = this.budget?.hold(incident) ?? null;
        if (room !== null) {
          this.d.tell(
            project,
            failedReportText(incident, `${parsed.why}; it was not asked again: ${room}`, acted),
          );
          return;
        }
        reply = await this.turn(id, known, reportAgain(parsed.why));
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

  /**
   * One turn of a run, charged to the budget: the turn as it is sent, so the next admission counts it, and its tokens
   * once the reply says what the session used so far.
   */
  private async turn(id: string, run: Run, text: string): Promise<{ text: string; isError: boolean }> {
    this.budget?.charge(0);
    const reply = await this.d.send(id, text);
    const total = reply.tokens ?? 0;
    if (total > run.charged) {
      this.budget?.charge(total - run.charged, 0);
      run.charged = total;
    }
    return reply;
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
