import type { AgentEvent, QuotaReading } from "./types";

type Limit = Extract<AgentEvent, { type: "rate_limit" }>;

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object") return value as Record<string, unknown>;
  return undefined;
}

// Only provider errors are evidence. Tool output, prompts and completed messages may quote an error.
export function usageRefusal(event: Record<string, unknown>): boolean {
  const data = event.type === "event_msg" ? record(event.payload) : event;
  if (!data || !["error", "turn.failed", "task_complete"].includes(String(data.type))) return false;
  const error = record(data.error) ?? data;
  const info = error.codex_error_info;
  if (
    [error.code, error.type, info, record(info)?.type].some(
      (code) => code === "usage_limit_exceeded" || code === "usageLimitExceeded",
    )
  )
    return true;
  const message = error.message ?? data.error;
  return (
    typeof message === "string" &&
    /^(?:error:\s*)?(?:you(?:['’]ve| have) hit your usage limit\b|usage_limit_exceeded\b)/i.test(
      message.trim(),
    )
  );
}

// One adapter serves the account. Share a refusal across cards and models until a fresh
// reading shows room, the reset arrives or a short probe interval expires.
export class CodexQuota {
  private blocked: { event: Limit; until: number } | undefined;
  private pending: Promise<Limit> | undefined;
  constructor(private readonly now = Date.now) {}
  current(): Limit | undefined {
    return this.blocked && this.blocked.until > this.now() ? this.blocked.event : undefined;
  }
  observe(reading: QuotaReading) {
    const held = this.current();
    if (!held) return;
    const pct = reading[held.window]?.usedPct;
    if (pct != null && pct < 100) this.blocked = undefined;
  }
  async refused(read: () => Promise<QuotaReading>): Promise<Limit> {
    const current = this.current();
    if (current) return current;
    this.pending ??= this.resolve(read).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  private async resolve(read: () => Promise<QuotaReading>): Promise<Limit> {
    const reading = await read().catch(() => null);
    // Prefer the longer exhausted window when both are full. A missing reading
    // still pauses the turn, with no invented percentage or reset timestamp.
    const window = (reading?.weekly?.usedPct ?? 0) >= 100 ? "weekly" : "session";
    const w = reading?.[window];
    const full = (w?.usedPct ?? 0) >= 100;
    const now = this.now();
    const reset = full && w?.resetsAt && Date.parse(w.resetsAt) > now ? w.resetsAt : null;
    const event: Limit = {
      type: "rate_limit",
      window,
      windowMinutes: full ? (w?.windowMinutes ?? null) : null,
      utilization: full ? 1 : null,
      resetsAt: reset,
      rejected: true,
      source: "refusal",
    };
    this.blocked = { event, until: reset ? Date.parse(reset) : now + 60_000 };
    return event;
  }
}
