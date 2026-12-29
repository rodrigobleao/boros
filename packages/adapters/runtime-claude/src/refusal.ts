import type { SDKAssistantMessage, TerminalReason } from "@anthropic-ai/claude-agent-sdk";

/**
 * How Claude Code says that it cannot take work now. Boros reads this here and nowhere else, so
 * that nothing outside this adapter depends on the wording of a vendor.
 */

/** A refusal is one short sentence. A longer text that holds the sentence is the agent quoting it. */
const MAX_REFUSAL_CHARS = 200;

/**
 * "You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)". The words between "your" and
 * "limit" say which limit: a window of time, or a model ("You've hit your Opus limit") when the plan
 * holds one model while the others still take work.
 */
const LIMIT_REACHED = /^you(?:'|’)ve hit your ([^·\n]*?)limit\b[^\n]*$/i;

/** A word of a limit that names a window of time, not a model: "5-hour", "weekly". */
const WINDOW_OF_TIME = /^(?:\d+-(?:minute|hour|day|week)s?|hourly|daily|weekly|monthly)$/i;

/**
 * A compaction that failed for quota wraps the refusal in its own complaint. The context did not
 * overflow for good: the request that would have made room was refused.
 */
const FAILED_COMPACTION = /^prompt is too long\s*[·:\u2013-]\s*automatic compaction failed:\s*/i;

type ErrorOfRequest = NonNullable<SDKAssistantMessage["error"]>;

const MODEL_NOT_FOUND = "model_not_found" satisfies ErrorOfRequest;

const INVALID_REQUEST = "invalid_request" satisfies ErrorOfRequest;

const END_REASONS_OF_FULL_CONTEXT: readonly string[] = [
  "prompt_too_long",
  "blocking_limit",
  "rapid_refill_breaker",
] satisfies readonly TerminalReason[];

const WORDS_OF_REQUEST_TOO_LONG =
  /prompt is too long|request_too_large|request too large|too many total text bytes/i;

const MODEL_WITHOUT_A_NAME = "that Claude Code uses for a route that names none";

function sayModelIsMissing(name: string): string {
  return `The model ${name} does not exist, or the account of Claude may not use it.`;
}

/**
 * The errors of a request to the model that are not about the work. The step is not at fault, so
 * the run is put off and no attempt is spent.
 */
const NOT_ABOUT_THE_WORK: Readonly<Record<string, string>> = {
  rate_limit: "Claude is out of quota.",
  overloaded: "The service of Claude is overloaded.",
  server_error: "The service of Claude answered with an error.",
  authentication_failed: "Claude Code is not signed in.",
  oauth_org_not_allowed: "The organization of this sign-in may not use Claude Code.",
  account_on_hold: "The account of Claude is on hold.",
  verification_required: "The account of Claude asks for verification.",
  billing_error: "The account of Claude has a billing problem.",
  cloud_credential_error: "The cloud credentials that Claude Code uses are not valid.",
  [MODEL_NOT_FOUND]: sayModelIsMissing(MODEL_WITHOUT_A_NAME),
} satisfies Readonly<Partial<Record<ErrorOfRequest, string>>>;

const EXTRA_USAGE_SERVING_STATUSES: readonly string[] = ["allowed", "allowed_warning"];

type ExtraUsageOfNotice = {
  readonly isUsingOverage?: boolean | undefined;
  readonly overageStatus?: string | undefined;
};

export function isServedOnExtraUsage(notice: ExtraUsageOfNotice): boolean {
  return (
    notice.isUsingOverage ?? EXTRA_USAGE_SERVING_STATUSES.some((status) => status === notice.overageStatus)
  );
}

/** The words that say which limit was hit, when the text is, as a whole, a refusal for quota. */
function limitOf(text: string): string | undefined {
  const sentence = text.trim().replace(FAILED_COMPACTION, "");
  if (sentence.length > MAX_REFUSAL_CHARS) return undefined;
  return LIMIT_REACHED.exec(sentence)?.[1];
}

/** Whether a text is, as a whole, the refusal of Claude Code for quota. */
export function isQuotaRefusal(text: string): boolean {
  return limitOf(text) !== undefined;
}

/** The model that a refusal names, in its words ("Opus"). Nothing when the limit is of the whole plan. */
export function modelNamedBy(text: string): string | undefined {
  const words = (limitOf(text) ?? "")
    .split(/\s+/)
    .filter((word) => word !== "" && !WINDOW_OF_TIME.test(word));
  return words.length === 0 ? undefined : words.join(" ");
}

/** What separates the parts of a model name, or of the words of a refusal: "claude-opus-4-5", "Opus 4.5". */
const BETWEEN_PARTS = /[^\p{L}\p{N}]+/u;

/** The parts of a name, in order and in small letters: `claude-opus-4-5` is claude, opus, 4 and 5. */
function partsOfModelName(name: string): string[] {
  return name
    .toLowerCase()
    .split(BETWEEN_PARTS)
    .filter((part) => part !== "");
}

/** Whether the parts `named` stand, one after the other and whole, among the parts of a name. */
function standsIn(named: readonly string[], parts: readonly string[]): boolean {
  return parts.some((_, from) => named.every((part, index) => parts[from + index] === part));
}

/**
 * The model that a refusal holds, spelled as the run asked for it: the requested model, when the
 * words of the refusal are parts of its name, whole and in the same order ("Opus 5" in
 * `claude-opus-5-6`, and not in `claude-opus-4-5`, whose 5 is another part). Nothing when the
 * refusal names no model or another one, and then the whole runtime is held.
 */
export function modelRefused(text: string, requested: string | undefined): string | undefined {
  const named = modelNamedBy(text);
  if (named === undefined || requested === undefined) return undefined;
  return standsIn(partsOfModelName(named), partsOfModelName(requested)) ? requested : undefined;
}

export function isModelNotFound(error: string | undefined): boolean {
  return error === MODEL_NOT_FOUND;
}

type RefusalForMissingModel = {
  readonly why: string;
  readonly model?: string;
  readonly modelMissing: true;
};

export function refuseForMissingModel(requested: string | undefined): RefusalForMissingModel {
  const why = sayModelIsMissing(requested ?? MODEL_WITHOUT_A_NAME);
  return { why, ...(requested === undefined ? {} : { model: requested }), modelMissing: true };
}

export function isInvalidRequest(error: string | undefined): boolean {
  return error === INVALID_REQUEST;
}

export function isRequestTooLong(endReason: string | undefined, said: string): boolean {
  if (endReason !== undefined) return END_REASONS_OF_FULL_CONTEXT.includes(endReason);
  return WORDS_OF_REQUEST_TOO_LONG.test(said);
}

export function cannotTakeWork(error: string | undefined): string | undefined {
  return error === undefined ? undefined : NOT_ABOUT_THE_WORK[error];
}
