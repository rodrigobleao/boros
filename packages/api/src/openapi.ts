import { z } from "zod";
import {
  API_VERSION,
  BAD_REQUEST,
  CONFLICT,
  EVENT_STREAM_TYPE,
  INTERNAL_ERROR,
  JSON_TYPE,
  METHOD_NOT_ALLOWED,
  MISDIRECTED_REQUEST,
  NOT_FOUND,
  PAYLOAD_TOO_LARGE,
  PROBLEM_KIND_PREFIX,
  PROBLEM_TYPE,
  SERVICE_UNAVAILABLE,
  UNAUTHORIZED,
  UNSUPPORTED_MEDIA_TYPE,
} from "./constants.ts";
import type { Route } from "./route.ts";
import { EventSchema } from "./routes.ts";
import { StreamViewSchema } from "./views.ts";

const PROBLEM_KINDS = [
  { kind: "unreadable-request", status: BAD_REQUEST, title: "The request cannot be read" },
  { kind: "unknown-caller", status: UNAUTHORIZED, title: "Who is asking is not known" },
  { kind: "not-found", status: NOT_FOUND, title: "Not found" },
  { kind: "method-not-allowed", status: METHOD_NOT_ALLOWED, title: "The method is not allowed" },
  { kind: "conflict", status: CONFLICT, title: "The request conflicts with what exists" },
  { kind: "too-large", status: PAYLOAD_TOO_LARGE, title: "The request is too large" },
  { kind: "not-json", status: UNSUPPORTED_MEDIA_TYPE, title: "The request is not JSON" },
  {
    kind: "misdirected-request",
    status: MISDIRECTED_REQUEST,
    title: "The request is addressed to another host",
  },
  { kind: "boros-failed", status: INTERNAL_ERROR, title: "boros failed" },
  { kind: "too-many-followers", status: SERVICE_UNAVAILABLE, title: "Too many clients follow the work" },
  { kind: "version-on-trial", status: SERVICE_UNAVAILABLE, title: "This version is still proving itself" },
] as const;

/** The problem that every failed request is answered with. Its `type` names the kind of problem, the same every time. */
const ProblemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string(),
  })
  .meta({ oneOf: describeEachKindOfProblem() });

function describeEachKindOfProblem(): unknown[] {
  return PROBLEM_KINDS.map(({ kind, status, title }) => ({
    properties: {
      type: { const: `${PROBLEM_KIND_PREFIX}${kind}` },
      title: { const: title },
      status: { const: status },
    },
  }));
}

const PROBLEMS: readonly (readonly [number, string])[] = [
  [BAD_REQUEST, "The request cannot be read."],
  [UNAUTHORIZED, "Who is asking is not known."],
  [NOT_FOUND, "There is no such thing here."],
  [CONFLICT, "The request conflicts with what exists."],
  [MISDIRECTED_REQUEST, "The Host of the request is not this machine."],
  [INTERNAL_ERROR, "boros failed by itself, and nothing was recorded."],
];

const BODY_PROBLEMS: readonly (readonly [number, string])[] = [
  [PAYLOAD_TOO_LARGE, "The body is larger than a request for work may be."],
  [UNSUPPORTED_MEDIA_TYPE, "The body is not sent as application/json."],
];

/** What a feed answers besides, when as many clients as it serves follow already. */
const FEED_PROBLEM = [SERVICE_UNAVAILABLE, "As many clients as boros serves follow already."] as const;

const RECORDING_PROBLEM = [
  SERVICE_UNAVAILABLE,
  "This version of boros is still proving itself, and nothing was recorded. Retry-After says in how many seconds to send the same request again.",
] as const;

const MESSAGE =
  "One message of the feed. On the line it is `id: <cursor>`, then `data: <the event as one line of JSON>`, then an empty line. A line that starts with a colon is a comment that carries nothing: it says the line is alive.";

const NAMED_SCHEMA_POINTER = "#/components/schemas/";

const NAMED_SHAPES: ReadonlyMap<z.core.$ZodType, string> = new Map<z.core.$ZodType, string>([
  [StreamViewSchema, "Card"],
  [EventSchema, "StoredEvent"],
]);

const STORED_EVENT =
  "An event as the log records it: its envelope, which says who caused it and when, and what happened. It is the log's own shape and not a promise of the API: it may gain fields, and a client reads those it knows.";

function schemaOf(schema: z.ZodType, io: "input" | "output" = "output"): z.core.JSONSchema.BaseSchema {
  const name = NAMED_SHAPES.get(schema);
  return name === undefined
    ? shapeWithNamedPartsPointed(schema, io)
    : { $ref: `${NAMED_SCHEMA_POINTER}${name}` };
}

function shapeWithNamedPartsPointed(
  schema: z.core.$ZodType,
  io: "input" | "output" = "output",
): z.core.JSONSchema.BaseSchema {
  return z.toJSONSchema(schema, {
    io,
    override: ({ zodSchema, jsonSchema }) => {
      const name = zodSchema === schema ? undefined : NAMED_SHAPES.get(zodSchema);
      if (name === undefined) return;
      for (const key of Object.keys(jsonSchema)) Reflect.deleteProperty(jsonSchema, key);
      jsonSchema.$ref = `${NAMED_SCHEMA_POINTER}${name}`;
    },
  });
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
  const told = [
    ...PROBLEMS,
    ...(route.body ? BODY_PROBLEMS : []),
    ...(route.feed ? [FEED_PROBLEM] : []),
    ...(route.records ? [RECORDING_PROBLEM] : []),
  ];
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
      schemas: {
        Card: shapeWithNamedPartsPointed(StreamViewSchema),
        Problem: schemaOf(ProblemSchema),
        StoredEvent: { ...shapeWithNamedPartsPointed(EventSchema), description: STORED_EVENT },
      },
      securitySchemes: { token: { type: "http", scheme: "bearer", description: "A token of boros." } },
    },
    security: [{ token: [] }],
  };
}
