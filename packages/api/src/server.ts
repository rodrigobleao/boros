import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Application } from "@boros/application";
import { mayDo, type Principal, ProjectIdSchema } from "@boros/kernel";
import { z } from "zod";
import type { Access } from "./access.ts";
import {
  API_VERSION,
  HEADERS_TIMEOUT_MS,
  INTERNAL_ERROR,
  JSON_TYPE,
  LINES_TYPE,
  MAX_BODY_BYTES,
  MAX_IDEMPOTENCY_KEY_CHARS,
  OK,
  PROBLEM_TYPE,
  REQUEST_TIMEOUT_MS,
} from "./constants.ts";
import { openApiOf } from "./openapi.ts";
import {
  notAllowed,
  notFound,
  notJson,
  Problem,
  tooLarge,
  unknownCaller,
  unreadable,
  wrongMethod,
} from "./problem.ts";
import type { Call, Reply, Route } from "./route.ts";
import { ROUTES } from "./routes.ts";

export type ApiParts = {
  readonly app: Application;
  readonly access: Access;
  /** The version of boros, for the document that describes the API. */
  readonly version: string;
  /** Called when a request left something to do. */
  readonly onWork?: () => void;
  /** Where a failure that is not the fault of the caller is written. */
  readonly onFailure?: (error: unknown) => void;
};

const BEARER = /^Bearer ([A-Za-z0-9_-]{1,200})$/;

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

function principalOf(access: Access, request: IncomingMessage): Principal {
  const [, token] = BEARER.exec(request.headers.authorization ?? "") ?? [];
  const principal = token === undefined ? undefined : access.principalOf(token);
  if (!principal) throw unknownCaller();
  return principal;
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

/**
 * Serves one request of the API: who is asking, whether the project is theirs, whether they may,
 * and then the operation. A project of another organization is not found, like one that does not exist.
 */
async function serve(parts: ApiParts, request: IncomingMessage, url: URL): Promise<Reply> {
  const { route, params } = match(request.method ?? "", url.pathname);
  const principal = principalOf(parts.access, request);
  const named = params["project"];
  const projectId = named === undefined ? undefined : ProjectIdSchema.safeParse(named);
  const found = projectId?.success ? parts.app.projects.find(projectId.data) : undefined;
  const project = found?.organization === principal.organization ? found : undefined;
  if (named !== undefined && !project) throw notFound("project");
  const place = { organization: principal.organization, ...(project ? { project: project.id } : {}) };
  if (!mayDo(principal, route.needs, place)) throw notAllowed();
  const call: Call = {
    app: parts.app,
    principal,
    project,
    params,
    query: Object.fromEntries(url.searchParams),
    body: route.body ? await bodyOf(request) : undefined,
    idempotencyKey: keyOf(request),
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
  return new Problem(
    INTERNAL_ERROR,
    "boros failed",
    "The request could not be served. Nothing was recorded.",
  );
}

function send(response: ServerResponse, status: number, type: string, text: string): void {
  response.writeHead(status, {
    "content-type": `${type}; charset=utf-8`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(text);
}

function answer(response: ServerResponse, reply: Reply): void {
  if ("lines" in reply) {
    const text = reply.lines.map((line) => `${JSON.stringify(line)}\n`).join("");
    send(response, reply.status, LINES_TYPE, text);
    return;
  }
  send(response, reply.status, JSON_TYPE, JSON.stringify(reply.body));
}

/** The HTTP server of the API. The caller chooses where it listens and when it closes. */
export function createApi(parts: ApiParts): Server {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://boros");
      answer(response, open(parts, request, url) ?? (await serve(parts, request, url)));
    } catch (error) {
      const problem = problemOf(parts, error);
      const headers = problem.status === unknownCaller().status ? { "www-authenticate": "Bearer" } : {};
      response.writeHead(problem.status, {
        "content-type": `${PROBLEM_TYPE}; charset=utf-8`,
        "cache-control": "no-store",
        ...headers,
      });
      response.end(JSON.stringify(problem.body()));
    }
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  return server;
}
