/** The economy and the usage tracker, recording their changes in the event log (ADR 0072). */
import type { RuntimeId } from "@boros/shared";
import { type EatState, Economy } from "../feast/economy";
import { type QuotaWindow, UsageTracker } from "../feast/usage";
import type { SystemEvents } from "./system";

/** An event about boros as a whole: no project or card. */
const SYSTEM = { project: "", card: null, actor: "heart" } as const;

export class RecordingEconomy extends Economy {
  constructor(
    private readonly events: SystemEvents,
    deps: ConstructorParameters<typeof Economy>[0],
  ) {
    super(deps);
  }

  override setEat(project: string, state: EatState, reason: string | null): void {
    const before = this.eatState(project);
    super.setEat(project, state, reason);
    // A reason may be what the user typed after `eat`: only the known pause reasons are recorded.
    const known = reason === "usage" || reason === "bask" ? reason : null;
    const was = before.reason === "usage" || before.reason === "bask" ? before.reason : null;
    if (before.state === state && was === known) return;
    this.events.record({
      kind: "eat.changed",
      project,
      card: null,
      actor: "heart",
      data: { state, reason: known },
    });
  }
}

export class RecordingUsageTracker extends UsageTracker {
  /** The refused windows already recorded (runtime/window -> reset time): retries refused again add nothing. */
  private readonly refused = new Map<string, string | null>();

  constructor(
    private readonly events: SystemEvents,
    ...deps: ConstructorParameters<typeof UsageTracker>
  ) {
    super(...deps);
    this.onReset((runtime, window) => {
      this.refused.delete(`${runtime}/${window}`);
      this.events.record({ kind: "quota.reset", ...SYSTEM, data: { runtime, window } });
    });
    this.onLimitsChanged((runtime) => {
      for (const window of ["session", "weekly"]) this.refused.delete(`${runtime}/${window}`);
      this.events.record({ kind: "quota.limits_changed", ...SYSTEM, data: { runtime } });
    });
  }

  override onRateLimit(runtime: RuntimeId, e: Parameters<UsageTracker["onRateLimit"]>[1]): void {
    super.onRateLimit(runtime, e);
    if (e.rejected) this.recordRefusal(runtime, e.window, e.resetsAt);
  }

  private recordRefusal(runtime: RuntimeId, window: QuotaWindow, resetsAt: string | null): void {
    const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    const reset = Number.isFinite(at) ? new Date(at).toISOString() : null;
    const key = `${runtime}/${window}`;
    if (this.refused.has(key) && this.refused.get(key) === reset) return;
    this.refused.set(key, reset);
    this.events.record({ kind: "quota.refused", ...SYSTEM, data: { runtime, window, resetsAt: reset } });
  }
}
