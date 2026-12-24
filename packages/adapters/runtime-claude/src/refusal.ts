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
};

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

/**
 * The model that a refusal holds, spelled as the run asked for it: the requested model, when every
 * word the refusal names is part of its name ("Opus" in `claude-opus-5-6`). Nothing when the refusal
 * names no model or another one, and then the whole runtime is held.
 */
export function modelRefused(text: string, requested: string | undefined): string | undefined {
  const named = modelNamedBy(text);
  if (named === undefined || requested === undefined) return undefined;
  const name = requested.toLowerCase();
  return named
    .toLowerCase()
    .split(" ")
    .every((word) => name.includes(word))
    ? requested
    : undefined;
}

/** Why a failed request means that Claude cannot take work now. Nothing when the failure is about the work. */
export function cannotTakeWork(error: string | undefined): string | undefined {
  return error === undefined ? undefined : NOT_ABOUT_THE_WORK[error];
}
