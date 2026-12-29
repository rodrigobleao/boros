import {
  MAX_ENDING_CHARS,
  type RunEnding,
  type RunLimits,
  type RunReport,
  type RunRequest,
  replaceLinesThatHoldKeys,
} from "@boros/application";
import { type Instant, InstantSchema, MICRO_USD_PER_USD, NO_USAGE, type RunUsage } from "@boros/kernel";
import { CommandsTimed } from "./commands-timed.ts";
import { MS_PER_RESET_UNIT } from "./constants.ts";
import { FetchesSeen } from "./fetches-seen.ts";
import { AssistantSchema, InitSchema, RateLimitSchema, type Result, ResultSchema } from "./messages.ts";
import {
  cannotTakeWork,
  isInvalidRequest,
  isModelNotFound,
  isQuotaRefusal,
  isRequestTooLong,
  isServedOnExtraUsage,
  modelRefused,
  refuseForMissingModel,
} from "./refusal.ts";
import { chargeRunOfSession } from "./session-charge.ts";
import { type SessionRef, writeSessionRef } from "./session-ref.ts";

/** Money is shown in dollars and cents. */
const CENT_DIGITS = 2;

const REJECTED = "rejected";

/** The model that Claude Code names when it speaks in place of the agent. */
const NOT_A_MODEL = "<synthetic>";

/** Why a refusal is for quota. */
const OUT_OF_QUOTA = "Claude is out of quota.";

const INVALID_WITHOUT_DETAIL = "Claude called the request invalid and gave no detail.";

type Said = ReturnType<typeof AssistantSchema.parse>;

/** `model` is the one model that is held, when the refusal named the model of the run. */
type Refusal = {
  readonly why: string;
  readonly until?: Instant;
  readonly model?: string;
  readonly modelMissing?: true;
};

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

function textOf(result: Result): string {
  return [result.result ?? "", ...result.errors].join(" ").trim();
}

function describeLimitThatStoppedRun(result: Result, limits: RunLimits): string | undefined {
  switch (result.subtype) {
    case "error_max_budget_usd":
      return `The run reached its cost limit of $${limits.costUsd.toFixed(CENT_DIGITS)} and was stopped.`;
    case "error_max_turns":
      return "The run reached its limit of turns and was stopped.";
    case "error_max_structured_output_retries":
      return "The agent did not give its answer in the form that was asked.";
    default:
      return undefined;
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
  private readonly access: RunRequest["access"];
  private readonly fetches = new FetchesSeen();
  private readonly commands = new CommandsTimed();
  private session: string | undefined;
  private refusal: Refusal | undefined;
  private wordsOfInvalidRequest: string | undefined;
  private result: Result | undefined;
  private modelThatAnswered: string | undefined;
  private breakage: string | undefined;
  private spoke = false;
  private stopped = false;

  /**
   * `before` is the session that this run picks up, with what it had consumed, when there is one.
   * `model` is the model of the route of the run, which a refusal may say is the one held.
   */
  constructor(
    before: SessionRef | undefined,
    startedAtMs: number,
    limits: RunLimits,
    access: RunRequest["access"],
    model?: string,
  ) {
    this.before = before;
    this.startedAtMs = startedAtMs;
    this.limits = limits;
    this.model = model;
    this.access = access;
    this.session = before?.id;
  }

  /** Takes in one message. Answers whether the turn is over. */
  see(message: unknown, atMs: number): "going" | "ended" {
    this.spoke = true;
    this.fetches.followMessageOfSession(message);
    this.commands.followCallsOfMessage(message, atMs);
    const init = InitSchema.safeParse(message);
    if (init.success) this.session = init.data.session_id;

    const limit = RateLimitSchema.safeParse(message);
    const notice = limit.success ? limit.data.rate_limit_info : undefined;
    if (notice?.status === REJECTED && !isServedOnExtraUsage(notice)) {
      const { resetsAt } = notice;
      const until =
        resetsAt === undefined
          ? {}
          : { until: InstantSchema.parse(Math.round(resetsAt * MS_PER_RESET_UNIT)) };
      this.refusal = { why: OUT_OF_QUOTA, ...until };
    }

    const said = AssistantSchema.safeParse(message);
    if (said.success) this.heard(said.data);

    const result = ResultSchema.safeParse(message);
    if (!result.success) return "going";
    if (this.isAnswerToNoticeLeftQueued(result.data)) return "going";
    this.result = result.data;
    this.session = result.data.session_id ?? this.session;
    return "ended";
  }

  private isAnswerToNoticeLeftQueued(result: Result): boolean {
    const noAnswer = (result.structured_output ?? undefined) === undefined;
    return this.before !== undefined && result.subtype === "success" && result.num_turns === 0 && noAnswer;
  }

  /** Notes that the stream of messages broke before the turn was over. */
  broke(error: unknown): void {
    this.breakage = error instanceof Error ? error.message : String(error);
  }

  /** Notes that the run was told to stop: a session cut short before it spoke still opened. */
  stop(atMs: number): void {
    this.stopped = true;
    this.commands.closeCallsStillOpen(atMs);
  }

  /** A message in the voice of the agent. When the request to the model failed, it says why. */
  private heard(said: Said): void {
    const isFromSubagent = typeof said.parent_tool_use_id === "string";
    if (!isFromSubagent) this.followInvalidRequest(said);
    if (isModelNotFound(said.error)) {
      if (!isFromSubagent) this.refusal = refuseForMissingModel(this.model);
      return;
    }
    const why = cannotTakeWork(said.error);
    if (why !== undefined) this.refuse(why);
    const inPlaceOfTheAgent = said.error !== undefined || said.message.model === NOT_A_MODEL;
    if (!inPlaceOfTheAgent) this.modelThatAnswered = said.message.model ?? this.modelThatAnswered;
    if (!inPlaceOfTheAgent && !isFromSubagent) this.refusal = this.refusalButForMissingModel();
    const texts = said.message.content.map((block) => block.text ?? "");
    const refused = texts.find(isQuotaRefusal);
    if (inPlaceOfTheAgent && refused !== undefined) this.refuse(OUT_OF_QUOTA, this.heldBy(refused));
  }

  private followInvalidRequest({ error, message }: Said): void {
    if (isInvalidRequest(error)) {
      this.wordsOfInvalidRequest = message.content
        .map(({ text }) => text)
        .join(" ")
        .trim();
      return;
    }
    const wentOn = error !== undefined || message.model !== NOT_A_MODEL;
    if (wentOn) this.wordsOfInvalidRequest = undefined;
  }

  /** The model that a refusal in these words holds, when they name the model of the run. */
  private heldBy(text: string): { readonly model?: string } {
    const model = modelRefused(text, this.model);
    return model === undefined ? {} : { model };
  }

  private refusalButForMissingModel(): Refusal | undefined {
    return this.refusal?.modelMissing === true ? undefined : this.refusal;
  }

  /** Keeps the instant that an earlier notice gave, which a later message without one would lose. */
  private refuse(why: string, held: { readonly model?: string } = {}): void {
    this.refusal = { ...this.refusalButForMissingModel(), why, ...held };
  }

  private postponed(refusal: Refusal): RunEnding {
    return { kind: "postponed", ...refusal };
  }

  /**
   * A session that said nothing at all: the program of Claude Code could not be started, or it ended
   * at once. That is no failure of the work, and whoever runs boros reads what the system said.
   */
  private unopened(): RunEnding {
    const said = replaceLinesThatHoldKeys(this.breakage ?? "it ended before it said anything.");
    const why = `Claude Code could not be started: ${said}`.slice(0, MAX_ENDING_CHARS);
    return { kind: "postponed", why, unopened: true };
  }

  private endingOfInvalidRequest(result?: Result): RunEnding | undefined {
    if (this.wordsOfInvalidRequest === undefined) return undefined;
    const said = this.wordsOfInvalidRequest || (result === undefined ? "" : textOf(result));
    if (isRequestTooLong(result?.terminal_reason, said)) return undefined;
    const why = replaceLinesThatHoldKeys(said || INVALID_WITHOUT_DETAIL).slice(0, MAX_ENDING_CHARS);
    return { kind: "invalid_request", why };
  }

  private endingWithoutResult(): RunEnding {
    if (this.refusal) return this.postponed(this.refusal);
    if (!this.spoke && !this.stopped) return this.unopened();
    const why = `Claude Code ended without a result. ${this.breakage ?? ""}`.trim();
    return this.endingOfInvalidRequest() ?? { kind: "failed", why };
  }

  private endingOfErrorNotRefused(result: Result): RunEnding {
    const limit = describeLimitThatStoppedRun(result, this.limits);
    if (limit !== undefined) return { kind: "failed", why: limit };
    const why = `Claude Code stopped with an error: ${textOf(result) || "it gave no detail."}`;
    return this.endingOfInvalidRequest(result) ?? { kind: "failed", why };
  }

  private ending(): RunEnding {
    const { result } = this;
    if (!result) return this.endingWithoutResult();
    const endedWell = result.subtype === "success" && !result.is_error;
    if (endedWell) {
      // What the answer means is not for the runtime to say: it hands it on as the agent gave it.
      const answer = result.structured_output;
      if (answer !== undefined && answer !== null) return { kind: "answered", answer };
      return { kind: "failed", why: `The agent ended without the answer that was asked. ${textOf(result)}` };
    }
    // A turn that did not end well after a refusal, or with the words of one, was refused.
    const text = textOf(result);
    const spoken = isQuotaRefusal(text) ? { why: OUT_OF_QUOTA, ...this.heldBy(text) } : undefined;
    const refusal = this.refusal ?? spoken;
    if (refusal) return this.postponed({ ...spoken, ...refusal });
    return this.endingOfErrorNotRefused(result);
  }

  /** The report of the run, once the session is over. */
  report(endedAtMs: number): RunReport {
    const { consumed, counts } = this.result
      ? chargeRunOfSession(this.before, totalsOf(this.result))
      : { consumed: NO_USAGE, counts: this.before ?? { totals: NO_USAGE } };
    const durationMs = Math.max(0, endedAtMs - this.startedAtMs);
    const usage = {
      ...consumed,
      durationMs,
      turns: Math.round(this.result?.num_turns ?? 0),
      ...this.measureCommandsOfSpokenSession(endedAtMs, durationMs),
      ...this.markCountsLostWithoutResult(),
      ...(this.modelThatAnswered === undefined ? {} : { model: this.modelThatAnswered }),
    };
    const session =
      this.session === undefined ? {} : { session: writeSessionRef({ ...counts, id: this.session }) };
    return this.addFetchesOfWebRun({ ending: this.ending(), usage, ...session });
  }

  private measureCommandsOfSpokenSession(
    endedAtMs: number,
    durationMs: number,
  ): Pick<RunUsage, "commandsMs"> {
    if (!this.spoke) return {};
    return { commandsMs: Math.min(durationMs, this.commands.measureOpenTimeUntil(endedAtMs)) };
  }

  private markCountsLostWithoutResult(): Pick<RunUsage, "notKnown"> {
    return this.spoke && this.result === undefined ? { notKnown: true } : {};
  }

  private addFetchesOfWebRun(report: RunReport): RunReport {
    switch (this.access) {
      case "web":
        return { ...report, fetched: this.fetches.listFetchesForReport() };
      case "write":
      case "read":
        return report;
    }
  }
}
