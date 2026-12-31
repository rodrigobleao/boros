import {
  BAD_REQUEST,
  CONFLICT,
  INTERNAL_ERROR,
  METHOD_NOT_ALLOWED,
  MISDIRECTED_REQUEST,
  NOT_FOUND,
  PAYLOAD_TOO_LARGE,
  PROBLEM_KIND_PREFIX,
  RETRY_AFTER_ON_TRIAL_SECONDS,
  SERVICE_UNAVAILABLE,
  UNAUTHORIZED,
  UNSUPPORTED_MEDIA_TYPE,
} from "./constants.ts";

/**
 * A request that cannot be served, told to the client in the form of RFC 9457: a `type` that names
 * the kind of problem, the same for every occurrence, so that a program tells the kinds apart by
 * it; a status; a short title that is always the same for the same kind; and a detail for this
 * occurrence.
 */
export class Problem extends Error {
  readonly status: number;
  readonly kind: string;
  readonly title: string;
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, kind: string, title: string, detail: string, retryAfterSeconds?: number) {
    super(detail);
    this.status = status;
    this.kind = kind;
    this.title = title;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  body(): { type: string; title: string; status: number; detail: string } {
    return {
      type: `${PROBLEM_KIND_PREFIX}${this.kind}`,
      title: this.title,
      status: this.status,
      detail: this.message,
    };
  }
}

export const unreadable = (detail: string) =>
  new Problem(BAD_REQUEST, "unreadable-request", "The request cannot be read", detail);

export const unknownCaller = () =>
  new Problem(
    UNAUTHORIZED,
    "unknown-caller",
    "Who is asking is not known",
    "Send a token of boros as a bearer token.",
  );

export const notFound = (what: string) =>
  new Problem(NOT_FOUND, "not-found", "Not found", `There is no ${what} here.`);

export const wrongMethod = () =>
  new Problem(
    METHOD_NOT_ALLOWED,
    "method-not-allowed",
    "The method is not allowed",
    "This path does not take this method.",
  );

/** What a request is answered with when its Host header names another machine, or nothing. */
export const misdirected = () =>
  new Problem(
    MISDIRECTED_REQUEST,
    "misdirected-request",
    "The request is addressed to another host",
    "boros answers only requests addressed to this machine: localhost, an address in 127.0.0.0/8 or [::1].",
  );

export const conflict = (detail: string) =>
  new Problem(CONFLICT, "conflict", "The request conflicts with what exists", detail);

export const tooLarge = () =>
  new Problem(
    PAYLOAD_TOO_LARGE,
    "too-large",
    "The request is too large",
    "A request for work is at most one megabyte.",
  );

export const notJson = () =>
  new Problem(
    UNSUPPORTED_MEDIA_TYPE,
    "not-json",
    "The request is not JSON",
    "Send the body as application/json.",
  );

/** What boros answers when it failed by itself. It says nothing of why: that is told where its troubles are. */
export const failed = () =>
  new Problem(
    INTERNAL_ERROR,
    "boros-failed",
    "boros failed",
    "The request could not be served. Nothing was recorded.",
  );

export const tooManyFollowers = () =>
  new Problem(
    SERVICE_UNAVAILABLE,
    "too-many-followers",
    "Too many clients follow the work",
    "As many clients as boros serves at once follow the work already. Close one, or come back later.",
  );

export const versionOnTrial = () =>
  new Problem(
    SERVICE_UNAVAILABLE,
    "version-on-trial",
    "This version is still proving itself",
    "This version of boros is still proving itself, and until it has, it takes nothing that it would have to record. Nothing was recorded. Send the same request again in some minutes.",
    RETRY_AFTER_ON_TRIAL_SECONDS,
  );
