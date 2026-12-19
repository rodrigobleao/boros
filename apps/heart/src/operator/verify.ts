import type { Incident, IncidentState } from "@boros/shared";
import { z } from "zod";
import { incidentName } from "./report";
import type { CloseInput } from "./shadow";

/** The event log consumer that verifies the operator's mitigations and closes its incidents (boros#1454). */
export const OPERATOR_VERIFY_CONSUMER = "operator-verify";

/** The kv key holding when verification began on this heart's database: older changes are not verified. */
export const OPERATOR_VERIFY_SINCE = "operator-verify.since";

/**
 * The kv prefix of an incident's verification state (`<prefix><id>`): `again` once it had its extra turn, then `asked`,
 * with the time of the failed mitigation's event that led to it.
 */
export const OPERATOR_VERIFY_PREFIX = "operator.verify.";

/** Where an incident's verification is: nothing yet, its extra turn given, or the user asked. */
export type VerifyState = "again" | "asked" | null;

const Stored = z.object({ step: z.enum(["again", "asked"]), at: z.string() });
type Stored = z.infer<typeof Stored>;

/** What the verification does with an incident change. */
export type VerifyDecision =
  | { kind: "close" }
  | { kind: "again" }
  | { kind: "ask" }
  | { kind: "none"; why: string };

/**
 * The verification rule (boros#1454): an incident closes only when it is resolved, which the incidents store does once
 * its detector's quiet check held for `incidents.quietMinutes`. A mitigated incident that opens again had a mitigation
 * that did not quiet its detector: the operator gets one more turn; when that one does not hold either, the user is
 * asked once, and nothing more happens until it resolves.
 */
export function verifyDecision(
  change: { from: IncidentState | null; to: IncidentState },
  state: VerifyState,
): VerifyDecision {
  if (change.to === "resolved")
    return change.from === "resolved" ? { kind: "none", why: "already resolved" } : { kind: "close" };
  if (change.from !== "mitigated" || change.to !== "open")
    return { kind: "none", why: "not a failed mitigation" };
  if (state === null) return { kind: "again" };
  if (state === "again") return { kind: "ask" };
  return { kind: "none", why: "the user was already asked" };
}

/** The incident change the verification reads, as the `incident.changed` event carries it. */
export interface VerifyEvent {
  at: string;
  data: { incident: number; from: IncidentState | null; to: IncidentState };
}

export interface VerifyDeps {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  now: () => Date;
  incidents: { get(id: number): Incident | null };
  /** The shadow record that scores the incident's proposal at its close. */
  shadow: { close(input: CloseInput): unknown };
  /** The head commands that ran in a project (its slug; "" for boros as a whole) between two instants. */
  ran(project: string, from: string, to: string): string[];
  /** One more operator turn for an incident whose mitigation did not quiet its detector. */
  again(incident: Incident, why: string): void;
  /** One needs_you question about an incident, for the user. */
  ask(incident: Incident, question: string): void;
  warn(line: string): void;
}

/**
 * The operator's verification (boros#1454): a consumer of `incident.changed`. A resolved incident is closed: its
 * proposal is scored against the commands that ran while it was open. A mitigation that did not quiet the detector gets
 * one more operator turn, then becomes one needs_you question. The verification state is kept in kv, written with its
 * effect, so an event delivered again does nothing.
 */
export class OperatorVerifier {
  constructor(private readonly d: VerifyDeps) {}

  /** Records when verification began, the first time it runs on this database. */
  init(): void {
    if (this.d.kv.get(OPERATOR_VERIFY_SINCE) === null)
      this.d.kv.set(OPERATOR_VERIFY_SINCE, this.d.now().toISOString());
  }

  /** One incident change from the event log. */
  follow(event: VerifyEvent): void {
    const since = this.d.kv.get(OPERATOR_VERIFY_SINCE);
    if (since !== null && event.at < since) return;
    const incident = this.d.incidents.get(event.data.incident);
    if (!incident) return;
    const key = `${OPERATOR_VERIFY_PREFIX}${incident.id}`;
    const stored = this.stateOf(key);
    const state = stored?.step ?? null;
    const decision = verifyDecision(event.data, state);
    if (decision.kind === "none") return;
    // A failed mitigation's event delivered again is no new failure: each step records the event it answered.
    if (decision.kind !== "close" && stored !== null && event.at <= stored.at) return;
    if (decision.kind === "close") {
      const until = incident.resolvedAt ?? this.d.now().toISOString();
      this.d.shadow.close({
        incident,
        ran: this.d.ran(incident.project, incident.openedAt, until),
        escalated: state === "asked",
      });
      return;
    }
    if (decision.kind === "again") {
      this.d.again(
        incident,
        `Your mitigation did not quiet the detector: ${incident.detector} saw the problem again (seen ${incident.count} times). This is your last turn on it before the user is asked.`,
      );
      this.d.kv.set(key, JSON.stringify({ step: "again", at: event.at } satisfies Stored));
      return;
    }
    this.d.ask(
      incident,
      `The operator's mitigation of ${incidentName(incident)} did not hold twice: its detector saw the problem again after its extra turn. What should boros do about it?`,
    );
    this.d.kv.set(key, JSON.stringify({ step: "asked", at: event.at } satisfies Stored));
  }

  private stateOf(key: string): Stored | null {
    const raw = this.d.kv.get(key);
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (e) {
      this.d.warn(
        `operator verify: ${key} is not JSON (${e instanceof Error ? e.message : String(e)}); read as none`,
      );
      return null;
    }
    const parsed = Stored.safeParse(value);
    if (parsed.success) return parsed.data;
    this.d.warn(`operator verify: ${key} does not hold: ${parsed.error.message}; read as none`);
    return null;
  }
}
