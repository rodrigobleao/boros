import type { Incident, Settings, SignalSeverity } from "@boros/shared";
import { z } from "zod";

/** The kv key of the operator's spend ledger: its turns of the last 24 hours, with their tokens. */
export const OPERATOR_LEDGER_KEY = "operator.budget.ledger";

/** The kv key of the incidents waiting for the operator's budget, most severe first. */
export const OPERATOR_QUEUE_KEY = "operator.budget.queue";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** Severity order, most severe first: the queue hands out a critical incident before a warning. */
export const SEVERITY_RANK: Readonly<Record<SignalSeverity, number>> = { critical: 0, warning: 1, info: 2 };
const RANK = SEVERITY_RANK;

/**
 * Whether an incident stops the flow (boros#1455): a critical one, as a red main, an open breaker or a stalled
 * pipeline are. Near the end of a quota window only those wake the operator; the rest wait for the window's room.
 */
export function stopsFlow(incident: Pick<Incident, "severity">): boolean {
  return incident.severity === "critical";
}

/** One quota window's use in the vendor-neutral shape (`session` or `weekly`): percent used, null when unknown. */
export interface QuotaWindowUse {
  usedPct: number | null;
}

/** The operator's runtime's quota, as `UsageSnapshot` holds it; null when there is no reading. */
export type QuotaUse = { session: QuotaWindowUse; weekly: QuotaWindowUse } | null;

/** One charge: a turn (or, with `turns` 0, tokens reported after a turn already counted when it was sent). */
const Turn = z.object({
  at: z.string(),
  tokens: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative().default(1),
});
const Ledger = z.array(Turn);
type Ledger = z.infer<typeof Ledger>;

const Waiting = z.object({
  incident: z.number().int(),
  severity: z.enum(["info", "warning", "critical"]),
  queuedAt: z.string(),
});
type Waiting = z.infer<typeof Waiting>;
const Queue = z.array(Waiting);

export interface BudgetDeps {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  now: () => Date;
  /** `feast.operator`. */
  settings: () => Settings["feast"]["operator"];
  /** The quota of the runtime the operator's role routes to now. */
  quota: () => QuotaUse;
  warn?: (line: string) => void;
}

/**
 * What the budget says about one incident that would wake the operator now. `ahead`: it was queued only because an
 * incident waiting ahead of it may take the room now (drain the queue).
 */
export type Admission = { kind: "wake" } | { kind: "queued"; why: string; ahead: boolean };

/** What the operator spent in the last hour and day, and what waits for it. */
export interface BudgetView {
  turnsLastHour: number;
  tokensLastDay: number;
  queued: Waiting[];
}

/**
 * The operator's budget (boros#1455, ADR 0087 part 3). Each operator turn is charged with its tokens. Past
 * `turnsPerHour` turns in the last hour or `tokensPerDay` tokens in the last 24 hours, an incident that would wake the
 * operator waits in a queue instead, and the most severe waiting incident goes first once there is room. Once any quota
 * window reaches `quotaGuard`, only flow-stopping (critical) incidents wake it; the others wait for the window's room.
 * The ledger and the queue live in kv, validated when read, so they outlive a restart.
 */
export class OperatorBudget {
  constructor(private readonly d: BudgetDeps) {}

  /**
   * Charges one operator turn with the tokens it used. A turn whose tokens are only known once it ends is charged
   * twice: `charge(0)` as it is sent, so the turn counts at once, then `charge(tokens, 0)` with what it used.
   */
  charge(tokens: number, turns = 1): void {
    const ledger = this.ledger();
    ledger.push({
      at: this.d.now().toISOString(),
      tokens: Math.max(0, Math.round(tokens)),
      turns: Math.max(0, Math.round(turns)),
    });
    this.d.kv.set(OPERATOR_LEDGER_KEY, JSON.stringify(ledger));
  }

  /** Why the budget holds an incident of this severity now; null when it may wake the operator. */
  hold(incident: Pick<Incident, "severity">): string | null {
    const limits = this.d.settings();
    const { turnsLastHour, tokensLastDay } = this.spent();
    if (turnsLastHour >= limits.turnsPerHour)
      return `the operator used its ${limits.turnsPerHour} turns of the last hour (feast.operator.turnsPerHour)`;
    if (tokensLastDay >= limits.tokensPerDay)
      return `the operator used ${tokensLastDay} of its ${limits.tokensPerDay} tokens of the last 24 hours (feast.operator.tokensPerDay)`;
    const window = this.guardedWindow(limits.quotaGuard);
    if (window && !stopsFlow(incident))
      return `the ${window} quota window is past ${Math.round(limits.quotaGuard * 100)}% (feast.operator.quotaGuard): only flow-stopping incidents wake the operator`;
    return null;
  }

  /**
   * An incident that would wake the operator: `wake` when the budget has room for it, else it is queued (once) with
   * why. A queued incident is handed out later by `next`. An incident already waiting takes the severity it has now
   * (an incident's severity follows its last reading), keeping its place among equals: a critical one that became a
   * warning no longer passes the quota guard.
   */
  admit(incident: Pick<Incident, "id" | "severity">): Admission {
    const held = this.hold(incident);
    // The room goes in the queue's order: one waiting incident as severe or more, which the budget admits now, comes
    // first, even when the new one could also start (boros#1455).
    const first =
      held === null
        ? this.ordered().find(
            (w) =>
              w.incident !== incident.id &&
              RANK[w.severity] <= RANK[incident.severity] &&
              this.hold(w) === null,
          )
        : undefined;
    if (held === null && !first) {
      this.drop(incident.id);
      return { kind: "wake" };
    }
    const why = held ?? `incident #${first?.incident} waits ahead of it for the operator's room`;
    const queue = this.queue();
    const waiting = queue.find((w) => w.incident === incident.id);
    if (!waiting) {
      queue.push({
        incident: incident.id,
        severity: incident.severity,
        queuedAt: this.d.now().toISOString(),
      });
      this.saveQueue(queue);
    } else if (waiting.severity !== incident.severity) {
      waiting.severity = incident.severity;
      this.saveQueue(queue);
    }
    return { kind: "queued", why, ahead: held === null };
  }

  /**
   * The waiting incident to wake the operator for now, taken off the queue: the most severe the budget admits, the
   * oldest among equals. Null when nothing waits or the budget admits none of them yet.
   */
  next(): number | null {
    const queue = this.ordered();
    const pick = queue.find((w) => this.hold(w) === null);
    if (!pick) return null;
    this.saveQueue(queue.filter((w) => w !== pick));
    return pick.incident;
  }

  /**
   * A waiting incident takes the severity it has now (an incident's severity follows its last reading), keeping when it
   * was queued: the queue's order is the current severity, then the oldest. Nothing for an incident not waiting.
   */
  refresh(incident: Pick<Incident, "id" | "severity">): void {
    const queue = this.queue();
    const waiting = queue.find((w) => w.incident === incident.id);
    if (!waiting || waiting.severity === incident.severity) return;
    waiting.severity = incident.severity;
    this.saveQueue(queue);
  }

  /** Forgets a waiting incident (it was resolved or handled meanwhile). */
  drop(incident: number): void {
    const queue = this.queue();
    const rest = queue.filter((w) => w.incident !== incident);
    if (rest.length !== queue.length) this.saveQueue(rest);
  }

  view(): BudgetView {
    return { ...this.spent(), queued: this.ordered() };
  }

  private spent(): { turnsLastHour: number; tokensLastDay: number } {
    const now = this.d.now().getTime();
    const ledger = this.ledger();
    return {
      turnsLastHour: ledger
        .filter((t) => now - Date.parse(t.at) < HOUR_MS)
        .reduce((sum, t) => sum + t.turns, 0),
      tokensLastDay: ledger.reduce((sum, t) => sum + t.tokens, 0),
    };
  }

  /** The first quota window at or past the guard, or null when none is (an unknown use never holds). */
  private guardedWindow(guard: number): "session" | "weekly" | null {
    const quota = this.d.quota();
    if (!quota) return null;
    for (const name of ["session", "weekly"] as const) {
      const used = quota[name].usedPct;
      if (used !== null && used >= guard * 100) return name;
    }
    return null;
  }

  private ordered(): Waiting[] {
    return this.queue().sort(
      (a, b) => RANK[a.severity] - RANK[b.severity] || a.queuedAt.localeCompare(b.queuedAt),
    );
  }

  /** The turns of the last 24 hours: older ones no longer count against any limit. */
  private ledger(): Ledger {
    const now = this.d.now().getTime();
    return (this.read(OPERATOR_LEDGER_KEY, Ledger) ?? []).filter((t) => now - Date.parse(t.at) < DAY_MS);
  }

  private queue(): Waiting[] {
    return this.read(OPERATOR_QUEUE_KEY, Queue) ?? [];
  }

  private saveQueue(queue: Waiting[]): void {
    this.d.kv.set(OPERATOR_QUEUE_KEY, JSON.stringify(queue));
  }

  /** A kv value validated by its schema; null when absent, and null with a warning when it does not hold. */
  private read<T>(key: string, schema: z.ZodType<T>): T | null {
    const raw = this.d.kv.get(key);
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (e) {
      this.d.warn?.(`operator budget: ${key} is not JSON (${e instanceof Error ? e.message : String(e)})`);
      return null;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    this.d.warn?.(`operator budget: ${key} does not hold: ${parsed.error.message}`);
    return null;
  }
}
