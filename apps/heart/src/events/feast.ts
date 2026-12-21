/** The economy and the usage tracker, recording their changes in the event log (ADR 0072). */
import type { RuntimeId } from "@boros/shared";
import type { Db } from "../db/database";
import { type EatState, Economy } from "../feast/economy";
import { type QuotaWindow, UsageTracker } from "../feast/usage";
import type { SystemEvents } from "./system";

/** The quota windows every runtime reports (the vendor-neutral shape). */
const WINDOWS: readonly QuotaWindow[] = ["session", "weekly"];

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
    // What was set, not what was asked: an eat-locked project's eat is not turned on (FIX-232).
    const after = this.eatState(project);
    // A reason may be what the user typed after `eat`: only the known pause reasons are recorded.
    const known = (r: string | null) => (r === "usage" || r === "bask" ? r : null);
    if (before.state === after.state && known(before.reason) === known(after.reason)) return;
    this.events.record({
      kind: "eat.changed",
      project,
      card: null,
      actor: "heart",
      data: { state: after.state, reason: known(after.reason) },
    });
  }
}

/** kv key of the record that a window of a runtime is paused: set when its refusal is recorded, cleared with its reset. */
function openKey(runtime: RuntimeId, window: QuotaWindow): string {
  return `quota.open:${runtime}/${window}`;
}

/**
 * The windows of `runtime` held as refused (boros#1600): those with an open-pause record, or whose last
 * `quota.refused` or `quota.reset` event is a refusal (a refusal an earlier release recorded). The record is current
 * state, so pruning system events (`disk.systemEventDays`) never decides whether the end of a pause is narrated. It
 * holds across a restart and when a reset event could not be stored. A change of the runtime's limits does not end a refusal: only a reset or a turn the runtime takes does.
 */
export function refusedWindows(log: Pick<Db, "all" | "kvGet">, runtime: RuntimeId): QuotaWindow[] {
  return WINDOWS.filter((window) => {
    // The open pause is current state (ADR 0072): the record kept when it opened outlives the pruning of its event.
    if (log.kvGet(openKey(runtime, window))) return true;
    return lastQuotaEvent(log, runtime, window)?.kind === "quota.refused";
  });
}

/** The last `quota.refused` or `quota.reset` event of a runtime's window in the log, or null. */
function lastQuotaEvent(
  log: Pick<Db, "all">,
  runtime: RuntimeId,
  window: QuotaWindow,
): { seq: number; kind: string } | null {
  const [last] = log.all<{ seq: number; kind: string }>(
    `SELECT seq, kind FROM events
     WHERE card IS NULL AND kind IN ('quota.refused', 'quota.reset')
       AND json_extract(data, '$.runtime') = ? AND json_extract(data, '$.window') = ?
     ORDER BY seq DESC LIMIT 1`,
    runtime,
    window,
  );
  return last ?? null;
}

export class RecordingUsageTracker extends UsageTracker {
  /** The refused windows already recorded (runtime/window -> reset time): retries refused again add nothing. */
  private readonly refused = new Map<string, string | null>();
  /** The state database, where the event log is: the log itself says which windows it still holds as refused. */
  private readonly log: Db;

  constructor(
    private readonly events: SystemEvents,
    ...deps: ConstructorParameters<typeof UsageTracker>
  ) {
    const [db, hub, notify, ...rest] = deps;
    super(db, hub, notify, ...rest);
    this.log = db;
    this.onReset((runtime, window, cause) => {
      // The retry of a refusal right after a reset: the runtime has accepted nothing yet. The refusal stays in the
      // log until the retry is accepted (`restored`); a retry that fails or is refused again changes nothing.
      if (cause !== "reset") return;
      this.recordReset(runtime, window);
    });
    this.onLimitsChanged((runtime) => {
      for (const window of WINDOWS) this.refused.delete(`${runtime}/${window}`);
      this.events.record({ kind: "quota.limits_changed", ...SYSTEM, data: { runtime } });
    });
  }

  override onRateLimit(runtime: RuntimeId, e: Parameters<UsageTracker["onRateLimit"]>[1]): void {
    super.onRateLimit(runtime, e);
    if (e.rejected) this.recordRefusal(runtime, e.window, e.resetsAt);
  }

  /**
   * `runtime` itself took a turn of work that was paused for quota, and the log still holds `window` as refused: the
   * refusal is over, whatever its reset time said (a retry accepted early, or a refusal with no reset time).
   * Recorded once as the window's reset, so the resumption is in the log and a later refusal of the same window is
   * recorded again (boros#1600). A change of limits, found by this turn or recorded before it, never stands for the
   * reset: the reset follows it, since the work that waited resumes either way. The caller names the runtime that
   * took the turn, never one that refused it (a fallback), and calls this for every window `refusedWindows` lists,
   * since the turn proves room on all of them (`Heart.quotaRestored`). The rules are the table in
   * docs/operations/settings.md.
   */
  override restored(runtime: RuntimeId, window: QuotaWindow, since: Date): void {
    const open = refusedWindows(this.log, runtime).includes(window);
    super.restored(runtime, window, since);
    if (!open) return;
    this.recordReset(runtime, window);
  }

  private recordReset(runtime: RuntimeId, window: QuotaWindow): void {
    this.refused.delete(`${runtime}/${window}`);
    this.log.run("DELETE FROM kv WHERE key = ?", openKey(runtime, window));
    this.events.record({ kind: "quota.reset", ...SYSTEM, data: { runtime, window } });
  }

  private recordRefusal(runtime: RuntimeId, window: QuotaWindow, resetsAt: string | null): void {
    const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    const reset = Number.isFinite(at) ? new Date(at).toISOString() : null;
    const key = `${runtime}/${window}`;
    if (this.refused.has(key) && this.refused.get(key) === reset) return;
    const before = lastQuotaEvent(this.log, runtime, window)?.seq ?? 0;
    this.events.record({ kind: "quota.refused", ...SYSTEM, data: { runtime, window, resetsAt: reset } });
    // `record` never throws: the mark and the dedupe entry are kept only when this append reached the log (a refusal
    // event newer than the window's last one before it), never because an earlier refusal is there. Otherwise a later
    // accepted turn would narrate the end of a pause never told, and the next refusal is tried again.
    const after = lastQuotaEvent(this.log, runtime, window);
    if (after === null || after.seq <= before || after.kind !== "quota.refused") return;
    this.refused.set(key, reset);
    this.log.kvSet(openKey(runtime, window), reset ?? "open");
  }
}
