import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Application } from "@boros/application";
import { type Instant, isThisMachine } from "@boros/kernel";
import { z } from "zod";
import type { Access, Caller } from "./access.ts";
import {
  API_VERSION,
  HEADERS_TIMEOUT_MS,
  JSON_TYPE,
  MAX_BODY_BYTES,
  MAX_IDEMPOTENCY_KEY_CHARS,
  OK,
  PROBLEM_TYPE,
  REQUEST_TIMEOUT_MS,
} from "./constants.ts";
import { Feeds, type Pause, timedPause } from "./feed.ts";
import { openApiOf } from "./openapi.ts";
import {
  failed,
  misdirected,
  notFound,
  notJson,
  Problem,
  tooLarge,
  unknownCaller,
  unreadable,
  versionOnTrial,
  wrongMethod,
} from "./problem.ts";
import type { Call, Reply, Route } from "./route.ts";
import { ROUTES } from "./routes.ts";

export type ApiParts = {
  readonly app: Application;
  readonly access: Access;
  /** The version of boros, for the document that describes the API and for what boros says of itself. */
  readonly version: string;
  /** The commit of the code that runs, when the entry point could tell it as it started. */
  readonly commit?: string | undefined;
  /** When this boros began to serve. */
  readonly since: Instant;
  /** When the last pass of the work ended, asked at each request. Nothing before the first one did. */
  readonly lastPassEndedAt?: () => Instant | undefined;
  readonly takesOrders?: () => boolean;
  /** The wait between two readings of the store by a feed. A timer, unless a test hands in its own. */
  readonly pause?: Pause;
  /** Called when a request left something to do. */
  readonly onWork?: () => void;
  /** Where a failure that is not the fault of the caller is written. */
  readonly onFailure?: (error: unknown) => void;
};

const BEARER = /^Bearer ([A-Za-z0-9_-]{1,200})$/;

/** The port at the end of a Host header, which is not compared: `[::1]:8787` names ::1. */
const HOST_PORT = /:[0-9]*$/;

/**
 * Whether the Host header of a request names this machine. A page that points a name of its own at
 * this machine sends that name, and a request with no Host names no machine.
 */
function isAddressedToThisMachine(request: IncomingMessage): boolean {
  return isThisMachine((request.headers.host ?? "").replace(HOST_PORT, ""));
}

type Matched = { readonly route: Route; readonly params: Record<string, string> };

/** The route that a method and a path name. A path that exists under another method says so. */
function match(method: string, path: string): Matched {
  let pathExists = false;
  for (const route of ROUTES) {
    const pattern = `^/${API_VERSION}${route.path.replaceAll(/\{([a-z]+)\}/g, "(?<$1>[^/]+)")}$`;
    const found = new RegExp(pattern).exec(path);
    if (!found) continue;
    if (route.method === method) return { route, params: { ...found.groups } };
    pathExists = true;
  }
  throw pathExists ? wrongMethod() : notFound("such path");
}

/** Who the token of a request stands for, at this moment: nobody, once the token stopped working. */
function knownBy(access: Access, request: IncomingMessage): Caller | undefined {
  const [, token] = BEARER.exec(request.headers.authorization ?? "") ?? [];
  return token === undefined ? undefined : access.callerOf(token);
}

function callerOf(access: Access, request: IncomingMessage): Caller {
  const caller = knownBy(access, request);
  if (!caller) throw unknownCaller();
  return caller;
}

/** Reads the body of a request as JSON, up to the size a request for work may have. */
async function bodyOf(request: IncomingMessage): Promise<unknown> {
  if (!(request.headers["content-type"] ?? "").startsWith(JSON_TYPE)) throw notJson();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += part.length;
    if (size > MAX_BODY_BYTES) throw tooLarge();
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw unreadable("The body is not JSON.");
  }
}

function keyOf(request: IncomingMessage): string | undefined {
  const key = request.headers["idempotency-key"];
  if (key === undefined) return undefined;
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_CHARS) {
    throw unreadable("The Idempotency-Key header is one text of at most 200 characters.");
  }
  return key;
}

/** The cursor that a client sends when it comes back to a feed, as browsers do: one text, or nothing. */
function lastEventIdOf(request: IncomingMessage): string | undefined {
  const id = request.headers["last-event-id"];
  // unobservable: types: only the types need it, since Node joins a header that was sent twice into one text
  return typeof id === "string" ? id : undefined;
}

/**
 * Serves one request of the API: who is asking, the project that the path names, and then the
 * operation. Whoever holds a token that works may do everything here: boros has one owner.
 */
async function serve(parts: ApiParts, request: IncomingMessage, url: URL): Promise<Reply> {
  const { route, params } = match(request.method ?? "", url.pathname);
  const caller = callerOf(parts.access, request);
  const named = params["project"];
  const project = parts.app.projects.all().find((each) => each.id === named);
  if (named !== undefined && !project) throw notFound("project");
  if (route.records && parts.takesOrders?.() === false) throw versionOnTrial();
  const call: Call = {
    app: parts.app,
    caller,
    project,
    params,
    query: Object.fromEntries(url.searchParams),
    body: route.body ? await bodyOf(request) : undefined,
    idempotencyKey: keyOf(request),
    lastEventId: lastEventIdOf(request),
    running: {
      version: parts.version,
      commit: parts.commit,
      since: parts.since,
      lastPassEndedAt: parts.lastPassEndedAt?.(),
    },
    onWork: parts.onWork ?? (() => {}),
  };
  return route.handle(call);
}

/** The paths that anyone may read: whether boros is up, and what its API is. */
function open(parts: ApiParts, request: IncomingMessage, url: URL): Reply | undefined {
  if (request.method !== "GET") return undefined;
  if (url.pathname === "/healthz") return { status: OK, body: { status: "up" } };
  if (url.pathname === `/${API_VERSION}/openapi.json`)
    return { status: OK, body: openApiOf(ROUTES, parts.version) };
  return undefined;
}

function problemOf(parts: ApiParts, error: unknown): Problem {
  if (error instanceof Problem) return error;
  if (error instanceof z.ZodError) {
    const where = error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`);
    return unreadable(where.join("; "));
  }
  parts.onFailure?.(error);
  return failed();
}

function send(response: ServerResponse, status: number, type: string, text: string): void {
  response.writeHead(status, {
    "content-type": `${type}; charset=utf-8`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(text);
}

/**
 * The HTTP server of the API. The caller chooses where it listens and when it closes. Closing it
 * ends every feed first: a line that stays open would keep the server from ever closing.
 */
export function createApi(parts: ApiParts): Server {
  const feeds = new Feeds({
    app: parts.app,
    pause: parts.pause ?? timedPause,
    onFailure: (error) => parts.onFailure?.(error),
  });
  // why: Node would answer a request with no Host by itself, with no problem, before boros could refuse it; held by "refuses a request with no Host, or an empty one, the same way"
  const server = createServer({ requireHostHeader: false }, async (request, response) => {
    try {
      if (!isAddressedToThisMachine(request)) throw misdirected();
      const url = new URL(request.url ?? "/", "http://boros");
      const reply = open(parts, request, url) ?? (await serve(parts, request, url));
      if ("body" in reply) return send(response, reply.status, JSON_TYPE, JSON.stringify(reply.body));
      // A feed goes on only for as long as the token that opened it works.
      feeds.open(response, reply.follow, () => knownBy(parts.access, request) !== undefined);
    } catch (error) {
      const problem = problemOf(parts, error);
      const headers = problem.status === unknownCaller().status ? { "www-authenticate": "Bearer" } : {};
      const { retryAfterSeconds } = problem;
      response.writeHead(problem.status, {
        "content-type": `${PROBLEM_TYPE}; charset=utf-8`,
        "cache-control": "no-store",
        ...headers,
        ...(retryAfterSeconds === undefined ? {} : { "retry-after": String(retryAfterSeconds) }),
      });
      response.end(JSON.stringify(problem.body()));
    }
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  const close = server.close.bind(server);
  server.close = (done) => {
    feeds.end();
    return close(done);
  };
  return server;
}
