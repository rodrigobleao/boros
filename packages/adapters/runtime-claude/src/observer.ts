import { MAX_ENDING_CHARS, type RunEnding, type RunLimits, type RunReport } from "@boros/application";
import { type Instant, InstantSchema, MICRO_USD_PER_USD, NO_USAGE, type RunUsage } from "@boros/kernel";
import { MS_PER_RESET_UNIT } from "./constants.ts";
import { AssistantSchema, InitSchema, RateLimitSchema, type Result, ResultSchema } from "./messages.ts";
import { cannotTakeWork, isQuotaRefusal } from "./refusal.ts";
import { type SessionRef, writeSessionRef } from "./session-ref.ts";

/** Money is shown in dollars and cents. */
const CENT_DIGITS = 2;

/** The status of a notice about a limit that means the request was not served. */
const REJECTED = "rejected";

/** The model that Claude Code names when it speaks in place of the agent. */
const NOT_A_MODEL = "<synthetic>";

type Refusal = { readonly why: string; readonly until?: Instant };

/** What a session consumed so far, as its last result says, in the units of boros. */
function totalsOf(result: Result): RunUsage {
  const models = Object.values(result.modelUsage);
  const sum = (pick: (model: (typeof models)[number]) => number) =>
    Math.round(models.reduce((total, model) => total + pick(model), 0));
  return {
    ...NO_USAGE,
    inputTokens: sum((model) => model.inputTokens),
    cacheWriteTokens: sum((model) => model.cacheCreationInputTokens),
    cacheReadTokens: sum((model) => model.cacheReadInputTokens),
    outputTokens: sum((model) => model.outputTokens),
    costMicroUsd: Math.round(result.total_cost_usd * MICRO_USD_PER_USD),
  };
}

/**
 * What this run consumed: the totals of the session, less what the session had consumed before.
 * Totals smaller than the ones before mean that Claude Code started counting again, and then all of
 * them belong to this run.
 */
function since(before: RunUsage, totals: RunUsage): RunUsage {
  const restarted =
    totals.inputTokens < before.inputTokens ||
    totals.cacheReadTokens < before.cacheReadTokens ||
    totals.outputTokens < before.outputTokens ||
    totals.costMicroUsd < before.costMicroUsd;
  if (restarted) return totals;
  return {
    ...NO_USAGE,
    inputTokens: totals.inputTokens - before.inputTokens,
    cacheWriteTokens: Math.max(0, totals.cacheWriteTokens - before.cacheWriteTokens),
    cacheReadTokens: totals.cacheReadTokens - before.cacheReadTokens,
    outputTokens: totals.outputTokens - before.outputTokens,
    costMicroUsd: totals.costMicroUsd - before.costMicroUsd,
  };
}

function textOf(result: Result): string {
  return [result.result ?? "", ...result.errors].join(" ").trim();
}

/** How a turn that did not end well failed, in words for whoever reads why a stream is parked. */
function failureOf(result: Result, limits: RunLimits): string {
  switch (result.subtype) {
    case "error_max_budget_usd":
      return `The run reached its cost limit of $${limits.costUsd.toFixed(CENT_DIGITS)} and was stopped.`;
    case "error_max_turns":
      return "The run reached its limit of turns and was stopped.";
    case "error_max_structured_output_retries":
      return "The agent did not give its answer in the form that was asked.";
    default:
      return `Claude Code stopped with an error: ${textOf(result) || "it gave no detail."}`;
  }
}

/**
 * Follows the messages of one session of Claude Code and makes the report of the run out of them:
 * how it ended, what it consumed and the session it left.
 */
export class RunObserver {
  private readonly before: SessionRef | undefined;
  private readonly startedAtMs: number;
  private readonly limits: RunLimits;
  private session: string | undefined;
  private refusal: Refusal | undefined;
  private result: Result | undefined;
  private breakage: string | undefined;
  private spoke = false;
  private stopped = false;

  /** `before` is the session that this run picks up, with what it had consumed, when there is one. */
  constructor(before: SessionRef | undefined, startedAtMs: number, limits: RunLimits) {
    this.before = before;
    this.startedAtMs = startedAtMs;
    this.limits = limits;
    this.session = before?.id;
  }

  /** Takes in one message. Answers whether the turn is over. */
  see(message: unknown): "going" | "ended" {
    this.spoke = true;
    const init = InitSchema.safeParse(message);
    if (init.success) this.session = init.data.session_id;

    const limit = RateLimitSchema.safeParse(message);
    if (limit.success && limit.data.rate_limit_info.status === REJECTED) {
      const { resetsAt } = limit.data.rate_limit_info;
      const until =
        resetsAt === undefined ? {} : { until: InstantSchema.parse(resetsAt * MS_PER_RESET_UNIT) };
      this.refusal = { why: "Claude is out of quota.", ...until };
    }

    const said = AssistantSchema.safeParse(message);
    if (said.success) this.heard(said.data);

    const result = ResultSchema.safeParse(message);
    if (!result.success) return "going";
    this.result = result.data;
    this.session = result.data.session_id ?? this.session;
    return "ended";
  }

  /** Notes that the stream of messages broke before the turn was over. */
  broke(error: unknown): void {
    this.breakage = error instanceof Error ? error.message : String(error);
  }

  /** Notes that the run was told to stop: a session cut short before it spoke still opened. */
  stop(): void {
    this.stopped = true;
  }

  /** A message in the voice of the agent. When the request to the model failed, it says why. */
  private heard(said: ReturnType<typeof AssistantSchema.parse>): void {
    const why = cannotTakeWork(said.error);
    if (why !== undefined) this.refuse(why);
    const inPlaceOfTheAgent = said.error !== undefined || said.message.model === NOT_A_MODEL;
    const texts = said.message.content.map((block) => block.text ?? "");
    if (inPlaceOfTheAgent && texts.some(isQuotaRefusal)) this.refuse("Claude is out of quota.");
  }

  /** Keeps the instant that an earlier notice gave, which a later message without one would lose. */
  private refuse(why: string): void {
    this.refusal = { ...this.refusal, why };
  }

  private postponed(refusal: Refusal): RunEnding {
    return { kind: "postponed", ...refusal };
  }

  /**
   * A session that said nothing at all: the program of Claude Code could not be started, or it ended
   * at once. That is no failure of the work, and whoever runs boros reads what the system said.
   */
  private unopened(): RunEnding {
    const said = this.breakage ?? "it ended before it said anything.";
    const why = `Claude Code could not be started: ${said}`.slice(0, MAX_ENDING_CHARS);
    return { kind: "postponed", why, unopened: true };
  }

  private ending(): RunEnding {
    const { result } = this;
    if (!result) {
      if (this.refusal) return this.postponed(this.refusal);
      if (!this.spoke && !this.stopped) return this.unopened();
      return { kind: "failed", why: `Claude Code ended without a result. ${this.breakage ?? ""}`.trim() };
    }
    const endedWell = result.subtype === "success" && !result.is_error;
    if (endedWell) {
      // What the answer means is not for the runtime to say: it hands it on as the agent gave it.
      const answer = result.structured_output;
      if (answer !== undefined && answer !== null) return { kind: "answered", answer };
      return { kind: "failed", why: `The agent ended without the answer that was asked. ${textOf(result)}` };
    }
    // A turn that did not end well after a refusal, or with the words of one, was refused.
    if (this.refusal) return this.postponed(this.refusal);
    if (isQuotaRefusal(textOf(result))) return this.postponed({ why: "Claude is out of quota." });
    return { kind: "failed", why: failureOf(result, this.limits) };
  }

  /** The report of the run, once the session is over. */
  report(endedAtMs: number): RunReport {
    const before = this.before?.totals ?? NO_USAGE;
    const totals = this.result ? totalsOf(this.result) : before;
    const consumed = this.result ? since(before, totals) : NO_USAGE;
    const usage = {
      ...consumed,
      durationMs: Math.max(0, endedAtMs - this.startedAtMs),
      turns: Math.round(this.result?.num_turns ?? 0),
    };
    const session =
      this.session === undefined ? {} : { session: writeSessionRef({ id: this.session, totals }) };
    return { ending: this.ending(), usage, ...session };
  }
}
