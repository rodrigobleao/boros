/**
 * How Claude Code says that it cannot take work now. Boros reads this here and nowhere else, so
 * that nothing outside this adapter depends on the wording of a vendor.
 */

/** A refusal is one short sentence. A longer text that holds the sentence is the agent quoting it. */
const MAX_REFUSAL_CHARS = 200;

/** "You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)" */
const LIMIT_REACHED = /^you(?:'|’)ve hit your [^·\n]*?limit\b[^\n]*$/i;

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

/** Whether a text is, as a whole, the refusal of Claude Code for quota. */
export function isQuotaRefusal(text: string): boolean {
  const sentence = text.trim().replace(FAILED_COMPACTION, "");
  return sentence.length <= MAX_REFUSAL_CHARS && LIMIT_REACHED.test(sentence);
}

/** Why a failed request means that Claude cannot take work now. Nothing when the failure is about the work. */
export function cannotTakeWork(error: string | undefined): string | undefined {
  return error === undefined ? undefined : NOT_ABOUT_THE_WORK[error];
}
