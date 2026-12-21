import type { RunEnding, RunReport } from "@boros/application";
import { type Instant, InstantSchema, NO_USAGE, type RunUsage } from "@boros/kernel";
import { z } from "zod";

/**
 * What boros reads of the events that `codex exec --json` prints, one JSON object per line. They
 * come from another program, so each one is unknown until a schema reads it. A line of a kind that
 * is not here is skipped.
 */

const ThreadStartedSchema = z.object({ type: z.literal("thread.started"), thread_id: z.string().min(1) });

const count = z.number().nonnegative().catch(0);

/** The end of a turn that went well. The input counts the tokens read from the cache too. */
const TurnCompletedSchema = z.object({
  type: z.literal("turn.completed"),
  usage: z.object({ input_tokens: count, cached_input_tokens: count, output_tokens: count }),
});

/** What the agent wrote. The last one of a turn is its answer. */
const AgentMessageSchema = z.object({
  type: z.literal("item.completed"),
  item: z.object({ type: z.literal("agent_message"), text: z.string() }),
});

/** An error of the service, as an event of its own or as the end of a turn that failed. */
const ErrorSchema = z.union([
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("turn.failed"), error: z.object({ message: z.string() }) }),
]);

/** "You’ve hit your usage limit. … or try again at Dec 26th, 2026 10:50 PM." */
const USAGE_LIMIT = /^(?:error:\s*)?(?:you(?:['’]ve| have) hit your usage limit\b|usage_limit_exceeded\b)/i;

/** The instant the limit is over, as Codex writes it: a day and a time of the clock of this machine. */
const TRY_AGAIN_AT =
  /try again at ([A-Z][a-z]{2})[a-z]* (\d{1,2})(?:st|nd|rd|th)?, (\d{4}) (\d{1,2}):(\d{2}) (AM|PM)/;

const HALF_DAY_HOURS = 12;

/** When Codex takes work again, read from its refusal. Nothing when the refusal does not say. */
export function retryInstant(message: string): Instant | undefined {
  const [, month, day, year, hour, minute, half] = TRY_AGAIN_AT.exec(message) ?? [];
  if (month === undefined || half === undefined) return undefined;
  const onTheClock = (Number(hour) % HALF_DAY_HOURS) + (half === "PM" ? HALF_DAY_HOURS : 0);
  const at = new Date(`${month} ${day}, ${year} ${onTheClock}:${minute}:00`).getTime();
  return Number.isFinite(at) ? InstantSchema.parse(at) : undefined;
}

export function isUsageLimit(message: string): boolean {
  return USAGE_LIMIT.test(message.trim());
}

/**
 * Follows the events of one run of Codex and makes the report of the run out of them: how it ended,
 * what it consumed and the session it left.
 */
export class CodexObserver {
  private session: string | undefined;
  private usage: RunUsage = NO_USAGE;
  private lastMessage: string | undefined;
  private lastError: string | undefined;

  constructor(session: string | undefined) {
    this.session = session;
  }

  /** Takes in one line of the output of Codex. */
  see(line: string): void {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    const started = ThreadStartedSchema.safeParse(event);
    if (started.success) this.session = started.data.thread_id;

    const completed = TurnCompletedSchema.safeParse(event);
    if (completed.success) {
      const { input_tokens, cached_input_tokens, output_tokens } = completed.data.usage;
      this.usage = {
        ...this.usage,
        inputTokens: this.usage.inputTokens + Math.max(0, input_tokens - cached_input_tokens),
        cacheReadTokens: this.usage.cacheReadTokens + cached_input_tokens,
        outputTokens: this.usage.outputTokens + output_tokens,
        turns: this.usage.turns + 1,
      };
    }

    const message = AgentMessageSchema.safeParse(event);
    if (message.success) this.lastMessage = message.data.item.text;

    const error = ErrorSchema.safeParse(event);
    if (error.success) this.lastError = "error" in error.data ? error.data.error.message : error.data.message;
  }

  private ending(answer: string | undefined, exitCode: number | null): RunEnding {
    if (this.lastError !== undefined && isUsageLimit(this.lastError)) {
      const until = retryInstant(this.lastError);
      return { kind: "postponed", why: "Codex is out of quota.", ...(until === undefined ? {} : { until }) };
    }
    if (this.lastError !== undefined)
      return { kind: "failed", why: `Codex stopped with an error: ${this.lastError}` };
    if (exitCode !== 0) return { kind: "failed", why: `Codex ended with exit code ${exitCode}.` };
    // What the answer means is not for the runtime to say: it hands it on as the agent gave it.
    const answered = parsed(answer ?? this.lastMessage);
    if (answered !== undefined) return { kind: "answered", answer: answered };
    return {
      kind: "failed",
      why: `The agent ended without the answer that was asked. ${this.lastMessage ?? ""}`.trim(),
    };
  }

  /**
   * The report of the run, once the process of Codex is over. `answer` is what Codex wrote as the
   * last answer of the agent, when it wrote one.
   */
  report(answer: string | undefined, exitCode: number | null, durationMs: number): RunReport {
    const usage = { ...this.usage, durationMs: Math.max(0, durationMs) };
    const session = this.session === undefined ? {} : { session: this.session };
    return { ending: this.ending(answer, exitCode), usage, ...session };
  }
}

function parsed(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}
