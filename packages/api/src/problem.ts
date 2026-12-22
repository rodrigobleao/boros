import {
  BAD_REQUEST,
  CONFLICT,
  FORBIDDEN,
  METHOD_NOT_ALLOWED,
  NOT_FOUND,
  PAYLOAD_TOO_LARGE,
  UNAUTHORIZED,
  UNSUPPORTED_MEDIA_TYPE,
} from "./constants.ts";

/**
 * A request that cannot be served, told to the client in the form of RFC 9457: a status, a short
 * title that is always the same for the same kind of problem, and a detail for this occurrence.
 */
export class Problem extends Error {
  readonly status: number;
  readonly title: string;

  constructor(status: number, title: string, detail: string) {
    super(detail);
    this.status = status;
    this.title = title;
  }

  body(): { title: string; status: number; detail: string } {
    return { title: this.title, status: this.status, detail: this.message };
  }
}

export const unreadable = (detail: string) => new Problem(BAD_REQUEST, "The request cannot be read", detail);

export const unknownCaller = () =>
  new Problem(UNAUTHORIZED, "Who is asking is not known", "Send a token of boros as a bearer token.");

export const notAllowed = () =>
  new Problem(FORBIDDEN, "The caller may not do this", "The token has no grant that allows it here.");

/** Also the answer for what belongs to another organization: its existence is nobody else's business. */
export const notFound = (what: string) => new Problem(NOT_FOUND, "Not found", `There is no ${what} here.`);

export const wrongMethod = () =>
  new Problem(METHOD_NOT_ALLOWED, "The method is not allowed", "This path does not take this method.");

export const conflict = (detail: string) =>
  new Problem(CONFLICT, "The request conflicts with what exists", detail);

export const tooLarge = () =>
  new Problem(PAYLOAD_TOO_LARGE, "The request is too large", "A request for work is at most one megabyte.");

export const notJson = () =>
  new Problem(UNSUPPORTED_MEDIA_TYPE, "The request is not JSON", "Send the body as application/json.");
