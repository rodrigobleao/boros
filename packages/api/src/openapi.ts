import { z } from "zod";
import {
  API_VERSION,
  BAD_REQUEST,
  CONFLICT,
  JSON_TYPE,
  NOT_FOUND,
  PROBLEM_TYPE,
  UNAUTHORIZED,
} from "./constants.ts";
import type { Route } from "./route.ts";

/** The problem that every failed request is answered with. */
const ProblemSchema = z.object({ title: z.string(), status: z.number().int(), detail: z.string() });

const PROBLEMS: readonly (readonly [number, string])[] = [
  [BAD_REQUEST, "The request cannot be read."],
  [UNAUTHORIZED, "Who is asking is not known."],
  [NOT_FOUND, "There is no such thing here."],
  [CONFLICT, "The request conflicts with what exists."],
];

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

function operationOf(route: Route): unknown {
  const answer = { schema: schemaOf(route.answers, "output") };
  const problems = PROBLEMS.map(([status, description]) => [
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
      [String(route.status)]: { description: "The answer.", content: { [JSON_TYPE]: answer } },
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
