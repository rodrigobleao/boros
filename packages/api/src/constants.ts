import { MS_PER_SECOND } from "@boros/kernel";

/** The versions of the HTTP protocol status codes that this API answers with. */
export const OK = 200;
export const ACCEPTED = 202;
export const BAD_REQUEST = 400;
export const UNAUTHORIZED = 401;
export const FORBIDDEN = 403;
export const NOT_FOUND = 404;
export const METHOD_NOT_ALLOWED = 405;
export const CONFLICT = 409;
export const PAYLOAD_TOO_LARGE = 413;
export const UNSUPPORTED_MEDIA_TYPE = 415;
export const INTERNAL_ERROR = 500;

/** A request with its steps written out is well under this. Anything larger is not a request for work. */
export const MAX_BODY_BYTES = 1_048_576;

/** How long a client has to send its headers, and its whole request, before the connection is dropped. */
export const HEADERS_TIMEOUT_MS = 10 * MS_PER_SECOND;
export const REQUEST_TIMEOUT_MS = 30 * MS_PER_SECOND;

/** How many lines of the trail one call gives when the caller does not say, and at most. */
export const DEFAULT_PAGE = 200;
export const MAX_PAGE = 1_000;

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
export const LINES_TYPE = "application/x-ndjson";

/** The version of the API, which is the first part of every path. */
export const API_VERSION = "v1";
