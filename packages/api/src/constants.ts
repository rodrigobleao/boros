import { MS_PER_SECOND, SECONDS_PER_MINUTE } from "@boros/kernel";

/** The versions of the HTTP protocol status codes that this API answers with. */
export const OK = 200;
export const ACCEPTED = 202;
export const BAD_REQUEST = 400;
export const UNAUTHORIZED = 401;
export const NOT_FOUND = 404;
export const METHOD_NOT_ALLOWED = 405;
export const CONFLICT = 409;
export const PAYLOAD_TOO_LARGE = 413;
export const UNSUPPORTED_MEDIA_TYPE = 415;
export const MISDIRECTED_REQUEST = 421;
export const INTERNAL_ERROR = 500;
export const SERVICE_UNAVAILABLE = 503;

/** A request with its steps written out is well under this. Anything larger is not a request for work. */
export const MAX_BODY_BYTES = 1_048_576;

/** How long a client has to send its headers, and its whole request, before the connection is dropped. */
export const HEADERS_TIMEOUT_MS = 10 * MS_PER_SECOND;
export const REQUEST_TIMEOUT_MS = 30 * MS_PER_SECOND;

export const RETRY_AFTER_ON_TRIAL_SECONDS = 2 * SECONDS_PER_MINUTE;

/** A key that makes a request safe to send twice is a short text chosen by the client. */
export const MAX_IDEMPOTENCY_KEY_CHARS = 200;

/** How many characters of a hash name a command or a stream. Enough for no two to meet. */
export const DERIVED_ID_CHARS = 48;

/** What every token of boros starts with, so that a scanner of leaked secrets can recognize one. */
export const TOKEN_PREFIX = "boros_";

/** The random part of a token, in bytes. */
export const TOKEN_BYTES = 32;

export const JSON_TYPE = "application/json";
export const PROBLEM_TYPE = "application/problem+json";
export const EVENT_STREAM_TYPE = "text/event-stream";

/** What the `type` of every problem starts with. It is a name to tell the kinds of problem apart by, not an address. */
export const PROBLEM_KIND_PREFIX = "urn:boros:problem:";

/**
 * How long a feed waits before it asks the store again when nothing is new. The store may be
 * written by another process, so asking it is the truth, and half a second is soon enough for
 * whoever watches.
 */
export const FEED_POLL_MS = 500;

/** How long a feed stays silent before a comment is sent on it: a proxy cuts a line that says nothing for half a minute or so. */
export const FEED_HEARTBEAT_MS = 15 * MS_PER_SECOND;

/** The most events a feed sends from one reading of the store: a client that comes back from far behind is served in turns. */
export const MAX_FEED_BATCH_EVENTS = 200;

/** The most clients that follow at once. boros has one owner and a few screens, and each client asks the store twice a second. */
export const MAX_FEED_CLIENTS = 16;

/** The version of the API, which is the first part of every path. */
export const API_VERSION = "v1";
