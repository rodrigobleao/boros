import { z } from "zod";
import {
  API_VERSION,
  BAD_REQUEST,
  CONFLICT,
  EVENT_STREAM_TYPE,
  JSON_TYPE,
  MISDIRECTED_REQUEST,
  NOT_FOUND,
  PROBLEM_TYPE,
  SERVICE_UNAVAILABLE,
  UNAUTHORIZED,
} from "./constants.ts";
import type { Route } from "./route.ts";

/** The problem that every failed request is answered with. Its `type` names the kind of problem, the same every time. */
const ProblemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
});

const PROBLEMS: readonly (readonly [number, string])[] = [
  [BAD_REQUEST, "The request cannot be read."],
  [UNAUTHORIZED, "Who is asking is not known."],
  [NOT_FOUND, "There is no such thing here."],
  [CONFLICT, "The request conflicts with what exists."],
  [MISDIRECTED_REQUEST, "The Host of the request is not this machine."],
];

/** What a feed answers besides, when as many clients as it serves follow already. */
const FEED_PROBLEM = [SERVICE_UNAVAILABLE, "As many clients as boros serves follow already."] as const;

const MESSAGE =
  "One message of the feed. On the line it is `id: <cursor>`, then `data: <the event as one line of JSON>`, then an empty line. A line that starts with a colon is a comment that carries nothing: it says the line is alive.";

function schemaOf(schema: z.ZodType, io: "input" | "output"): unknown {
  return z.toJSONSchema(schema, { io, unrepresentable: "any" });
}

function parametersOf(route: Route): unknown[] {
  const inPath = [...route.path.matchAll(/\{([a-z]+)\}/g)].map(([, name]) => ({
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  const inQuery = Object.entries(route.query?.shape ?? {}).map(([name, schema]) => ({
    name,
    in: "query",
    required: false,
    schema: schemaOf(schema, "input"),
  }));
  return [...inPath, ...inQuery];
}

/** What a route answers when all goes well: one JSON value, or the messages of a feed. */
function contentOf(route: Route): unknown {
  // unobservable: encoding: what is answered is what zod describes unless it is told otherwise, and saying so is for whoever reads
  const answer = schemaOf(route.answers, "output");
  if (!route.feed) return { [JSON_TYPE]: { schema: answer } };
  const message = {
    type: "object",
    description: MESSAGE,
    required: ["id", "data"],
    properties: { id: { type: "string", pattern: "^[0-9]+$" }, data: answer },
  };
  return { [EVENT_STREAM_TYPE]: { schema: message } };
}

function operationOf(route: Route): unknown {
  const told = route.feed ? [...PROBLEMS, FEED_PROBLEM] : PROBLEMS;
  const problems = told.map(([status, description]) => [
    String(status),
    { description, content: { [PROBLEM_TYPE]: { schema: { $ref: "#/components/schemas/Problem" } } } },
  ]);
  return {
    operationId: route.id,
    summary: route.summary,
    parameters: parametersOf(route),
    ...(route.body
      ? {
          requestBody: {
            required: true,
            content: { [JSON_TYPE]: { schema: schemaOf(route.body, "input") } },
          },
        }
      : {}),
    responses: {
      [String(route.status)]: { description: "The answer.", content: contentOf(route) },
      ...Object.fromEntries(problems),
    },
  };
}

/**
 * The description of the API in the OpenAPI format, made from the same list of routes that the
 * server answers from.
 */
export function openApiOf(routes: readonly Route[], version: string): unknown {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routes) {
    const path = `/${API_VERSION}${route.path}`;
    paths[path] = { ...paths[path], [route.method.toLowerCase()]: operationOf(route) };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "boros",
      version,
      description: "Ask boros for work, follow the streams that carry it out, and say what becomes of them.",
    },
    paths,
    components: {
      schemas: { Problem: schemaOf(ProblemSchema, "output") },
      securitySchemes: { token: { type: "http", scheme: "bearer", description: "A token of boros." } },
    },
    security: [{ token: [] }],
  };
}
