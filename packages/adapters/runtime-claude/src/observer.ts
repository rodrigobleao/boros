import { MAX_ENDING_CHARS, type RunEnding, type RunLimits, type RunReport } from "@boros/application";
import { type Instant, InstantSchema, MICRO_USD_PER_USD, NO_USAGE, type RunUsage } from "@boros/kernel";
import { MS_PER_RESET_UNIT } from "./constants.ts";
import { AssistantSchema, InitSchema, RateLimitSchema, type Result, ResultSchema } from "./messages.ts";
import { cannotTakeWork, isQuotaRefusal, modelRefused } from "./refusal.ts";
import { type SessionRef, writeSessionRef } from "./session-ref.ts";

/** Money is shown in dollars and cents. */
const CENT_DIGITS = 2;

/** The status of a notice about a limit that means the request was not served. */
const REJECTED = "rejected";

/** The model that Claude Code names when it speaks in place of the agent. */
const NOT_A_MODEL = "<synthetic>";

/** Why a refusal is for quota. */
const OUT_OF_QUOTA = "Claude is out of quota.";

const NO_TURN_TAKEN = "Claude Code took no turn of the run:";

const NO_DETAIL_GIVEN = "it gave no detail.";

/** `model` is the one model that is held, when the refusal named the model of the run. */
type Refusal = { readonly why: string; readonly until?: Instant; readonly model?: string };

function sessionTotalsNoSmallerThan(result: Result, floor: RunUsage): RunUsage {
  const models = Object.values(result.modelUsage);
  const sum = (pick: (model: (typeof models)[number]) => number) =>
    Math.round(models.reduce((total, model) => total + pick(model), 0));
  return {
    ...NO_USAGE,
    inputTokens: Math.max(
      floor.inputTokens,
      sum((model) => model.inputTokens),
    ),
    cacheWriteTokens: Math.max(
      floor.cacheWriteTokens,
      sum((model) => model.cacheCreationInputTokens),
    ),
    cacheReadTokens: Math.max(
      floor.cacheReadTokens,
      sum((model) => model.cacheReadInputTokens),
    ),
    outputTokens: Math.max(
      floor.outputTokens,
      sum((model) => model.outputTokens),
    ),
    costMicroUsd: Math.max(floor.costMicroUsd, Math.round(result.total_cost_usd * MICRO_USD_PER_USD)),
  };
}

type RunChargeAndKeptTotals = { readonly consumed: RunUsage; readonly kept: RunUsage };

function chargeRunSinceKeptTotals(before: RunUsage, result: Result): RunChargeAndKeptTotals {
  const totals = sessionTotalsNoSmallerThan(result, NO_USAGE);
  const wentDown =
    totals.inputTokens < before.inputTokens ||
    totals.cacheReadTokens < before.cacheReadTokens ||
    totals.outputTokens < before.outputTokens ||
    totals.costMicroUsd < before.costMicroUsd;
  // why: totals that went down with a turn are a session that counts from zero again, and with no turn they are no consumption; held by "is charged nothing but its duration when the totals went down, and keeps the totals boros kept"
  if (wentDown && Math.round(result.num_turns) > 0) return { consumed: totals, kept: totals };
  if (wentDown) return { consumed: NO_USAGE, kept: sessionTotalsNoSmallerThan(result, before) };
  const consumed = {
    ...NO_USAGE,
    inputTokens: totals.inputTokens - before.inputTokens,
    cacheWriteTokens: Math.max(0, totals.cacheWriteTokens - before.cacheWriteTokens),
    cacheReadTokens: totals.cacheReadTokens - before.cacheReadTokens,
    outputTokens: totals.outputTokens - before.outputTokens,
    costMicroUsd: totals.costMicroUsd - before.costMicroUsd,
  };
  return { consumed, kept: totals };
}

function textOf(result: Result): string {
  return [result.result ?? "", ...result.errors].join(" ").trim();
}

/** How a turn that did not end well failed, in words for whoever reads why a stream is parked. */
function failureOf(result: Result, limits: RunLimits): string {
  switch (result.subtype) {
    case "error_max_budget_usd":
      return `The run reached its cost limit of $${limits.costUsd.toFixed(CENT_DIGITS)} and was stopped.`;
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
  private readonly model: string | undefined;
  private session: string | undefined;
  private refusal: Refusal | undefined;
  private result: Result | undefined;
  private breakage: string | undefined;
  private spoke = false;
  private stopped = false;

  /**
   * `before` is the session that this run picks up, with what it had consumed, when there is one.
   * `model` is the model of the route of the run, which a refusal may say is the one held.
   */
  constructor(before: SessionRef | undefined, startedAtMs: number, limits: RunLimits, model?: string) {
    this.before = before;
    this.startedAtMs = startedAtMs;
    this.limits = limits;
    this.model = model;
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
      this.refusal = { why: OUT_OF_QUOTA, ...until };
    }

    const said = AssistantSchema.safeParse(message);
    if (said.success) this.heard(said.data);

    const result = ResultSchema.safeParse(message);
    if (!result.success) return "going";
    const isAnswerToNotice = this.isAnswerToNoticeLeftQueued(result.data);
    this.result = result.data;
    this.session = result.data.session_id ?? this.session;
    // why: a session that was picked up may answer a notice left in its queue before it answers the prompt; held by "reads past the result that answered a notice the session before left, to the answer to the prompt"
    if (isAnswerToNotice) return "going";
    return "ended";
  }

  private isAnswerToNoticeLeftQueued(result: Result): boolean {
    const noAnswer = (result.structured_output ?? undefined) === undefined;
    const endedWell = result.subtype === "success" && !result.is_error;
    return this.before !== undefined && endedWell && result.num_turns === 0 && noAnswer;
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
    this.result = undefined;
    const why = cannotTakeWork(said.error);
    if (why !== undefined) this.refuse(why);
    const inPlaceOfTheAgent = said.error !== undefined || said.message.model === NOT_A_MODEL;
    const texts = said.message.content.map((block) => block.text ?? "");
    const refused = texts.find(isQuotaRefusal);
    if (inPlaceOfTheAgent && refused !== undefined) this.refuse(OUT_OF_QUOTA, this.heldBy(refused));
  }

  /** The model that a refusal in these words holds, when they name the model of the run. */
  private heldBy(text: string): { readonly model?: string } {
    const model = modelRefused(text, this.model);
    return model === undefined ? {} : { model };
  }

  /** Keeps the instant that an earlier notice gave, which a later message without one would lose. */
  private refuse(why: string, held: { readonly model?: string } = {}): void {
    this.refusal = { ...this.refusal, why, ...held };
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
    }
    return this.endingWithoutAnswer(result, endedWell);
  }

  private endingWithoutAnswer(result: Result, endedWell: boolean): RunEnding {
    const noTurn = this.tookNoTurnWithoutStop(result);
    const refusal = this.refusalAfterResult(result);
    if (refusal && (noTurn || !endedWell)) return this.postponed(refusal);
    if (noTurn) return this.postponedForNoTurn(result);
    if (endedWell) {
      return { kind: "failed", why: `The agent ended without the answer that was asked. ${textOf(result)}` };
    }
    return { kind: "failed", why: failureOf(result, this.limits) };
  }

  private refusalAfterResult(result: Result): Refusal | undefined {
    const text = textOf(result);
    const spoken = isQuotaRefusal(text) ? { why: OUT_OF_QUOTA, ...this.heldBy(text) } : undefined;
    const refusal = this.refusal ?? spoken;
    return refusal === undefined ? undefined : { ...spoken, ...refusal };
  }

  private tookNoTurnWithoutStop(result: Result): boolean {
    return Math.round(result.num_turns) === 0 && !this.stopped;
  }

  private postponedForNoTurn(result: Result): RunEnding {
    const why = `${NO_TURN_TAKEN} ${textOf(result) || NO_DETAIL_GIVEN}`.slice(0, MAX_ENDING_CHARS);
    return { kind: "postponed", why };
  }

  holdsOnlyAnswerToQueuedNotice(): boolean {
    return this.result !== undefined && this.isAnswerToNoticeLeftQueued(this.result);
  }

  isPutOffForNoTurn(): boolean {
    const { result } = this;
    if (result === undefined || !this.tookNoTurnWithoutStop(result)) return false;
    return this.ending().kind !== "answered" && this.refusalAfterResult(result) === undefined;
  }

  /** The report of the run, once the session is over. */
  report(endedAtMs: number): RunReport {
    const before = this.before?.totals ?? NO_USAGE;
    const { consumed, kept } = this.result
      ? chargeRunSinceKeptTotals(before, this.result)
      : { consumed: NO_USAGE, kept: before };
    const usage = {
      ...consumed,
      durationMs: Math.max(0, endedAtMs - this.startedAtMs),
      turns: Math.round(this.result?.num_turns ?? 0),
    };
    const session =
      this.session === undefined ? {} : { session: writeSessionRef({ id: this.session, totals: kept }) };
    return { ending: this.ending(), usage, ...session };
  }
}
