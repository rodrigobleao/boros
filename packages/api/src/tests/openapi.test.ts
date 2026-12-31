import { describe, expect, it } from "vitest";
import { openApiOf } from "../openapi.ts";
import { ROUTES } from "../routes.ts";

const document = openApiOf(ROUTES, "0.5.0-test");

/** The operation of the document at a path, as the document says it. */
const at = (path: string, method = "get") => ({ paths: { [path]: { [method]: expect.anything() } } });

describe("the document of the API", () => {
  it("describes the feed: its media type, the shape of a message, where to go on from and when it is refused", () => {
    expect(document).toMatchObject(at("/v1/projects/{project}/feed"));
    expect(document).toMatchObject({
      paths: {
        "/v1/projects/{project}/feed": {
          get: {
            operationId: "followProject",
            parameters: [
              { name: "project", in: "path", required: true, schema: { type: "string" } },
              {
                name: "after",
                in: "query",
                required: false,
                schema: { type: "string", pattern: "^[0-9]{1,15}$" },
              },
            ],
            responses: {
              "200": {
                description: "The answer.",
                content: {
                  "text/event-stream": {
                    schema: {
                      type: "object",
                      description:
                        "One message of the feed. On the line it is `id: <cursor>`, then `data: <the event as one line of JSON>`, then an empty line. A line that starts with a colon is a comment that carries nothing: it says the line is alive.",
                      required: ["id", "data"],
                      properties: {
                        id: { type: "string", pattern: "^[0-9]+$" },
                        data: { $ref: "#/components/schemas/StoredEvent" },
                      },
                    },
                  },
                },
              },
              "503": {
                description: "As many clients as boros serves follow already.",
                content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } },
              },
            },
          },
        },
      },
    });
  });

  it("says of the feed every problem that any route may answer, and the one of its own", () => {
    const paths: unknown = Reflect.get(Object(document), "paths");
    const feed: unknown = Reflect.get(Object(paths), "/v1/projects/{project}/feed");
    const responses: unknown = Reflect.get(Object(Reflect.get(Object(feed), "get")), "responses");
    expect(Object.keys(Object(responses)).sort()).toEqual([
      "200",
      "400",
      "401",
      "404",
      "409",
      "421",
      "500",
      "503",
    ]);
  });

  it("says of each operation the problems its request may be answered with, and 413 and 415 only where it takes a body", () => {
    const statusesOf = (path: string, method: string) => {
      const paths: unknown = Reflect.get(Object(document), "paths");
      const operation: unknown = Reflect.get(Object(Reflect.get(Object(paths), path)), method);
      return Object.keys(Object(Reflect.get(Object(operation), "responses"))).sort();
    };
    const readOnly = ["400", "401", "404", "409", "421", "500"];
    const withBody = ["400", "401", "404", "409", "413", "415", "421", "500"];
    expect(statusesOf("/v1/service", "get")).toEqual(["200", ...readOnly]);
    expect(statusesOf("/v1/projects/{project}/streams/{stream}/resume", "post")).toEqual([
      "200",
      ...readOnly,
      "503",
    ]);
    expect(statusesOf("/v1/projects/{project}/requests", "post")).toEqual(["202", ...withBody, "503"]);
    expect(statusesOf("/v1/projects/{project}/streams/{stream}/cancel", "post")).toEqual([
      "200",
      ...withBody,
      "503",
    ]);
    expect(statusesOf("/v1/projects/{project}/streams/{stream}/authorize", "post")).toEqual([
      "200",
      ...withBody,
      "503",
    ]);
    expect(document).toMatchObject({
      paths: {
        "/v1/projects/{project}/requests": {
          post: {
            responses: {
              "413": { description: "The body is larger than a request for work may be." },
              "415": { description: "The body is not sent as application/json." },
              "500": {
                description: "boros failed by itself, and nothing was recorded.",
                content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } },
              },
            },
          },
        },
      },
    });
    for (const route of ROUTES) {
      const statuses = statusesOf(`/v1${route.path}`, route.method.toLowerCase());
      expect(statuses).toContain("500");
      expect(statuses.includes("413"), route.id).toBe(route.body !== undefined);
      expect(statuses.includes("415"), route.id).toBe(route.body !== undefined);
      expect(statuses, route.id).not.toContain("405");
    }
  });

  it("lists every kind of problem once, by the type a client reads, with its status and its title", () => {
    const kind = (name: string, status: number, title: string) => ({
      properties: {
        type: { const: `urn:boros:problem:${name}` },
        title: { const: title },
        status: { const: status },
      },
    });
    expect(document).toMatchObject({
      components: {
        schemas: {
          Problem: {
            properties: { status: { type: "integer" } },
            oneOf: [
              kind("unreadable-request", 400, "The request cannot be read"),
              kind("unknown-caller", 401, "Who is asking is not known"),
              kind("not-found", 404, "Not found"),
              kind("method-not-allowed", 405, "The method is not allowed"),
              kind("conflict", 409, "The request conflicts with what exists"),
              kind("too-large", 413, "The request is too large"),
              kind("not-json", 415, "The request is not JSON"),
              kind("misdirected-request", 421, "The request is addressed to another host"),
              kind("boros-failed", 500, "boros failed"),
              kind("too-many-followers", 503, "Too many clients follow the work"),
              kind("version-on-trial", 503, "This version is still proving itself"),
            ],
          },
        },
      },
    });
  });

  it("says of every route that a request whose Host is not this machine is refused", () => {
    for (const route of ROUTES) {
      expect(document).toMatchObject({
        paths: {
          [`/v1${route.path}`]: {
            [route.method.toLowerCase()]: {
              responses: {
                "421": {
                  description: "The Host of the request is not this machine.",
                  content: {
                    "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } },
                  },
                },
              },
            },
          },
        },
      });
    }
  });

  it("answers JSON on every route that is not a feed, and a 503 only on those that record something", () => {
    const feeds = ROUTES.filter((route) => route.feed).map((route) => route.id);
    expect(feeds).toEqual(["followProject"]);
    for (const route of ROUTES.filter((each) => !each.feed)) {
      expect(document).toMatchObject({
        paths: {
          [`/v1${route.path}`]: {
            [route.method.toLowerCase()]: {
              responses: { [String(route.status)]: { content: { "application/json": expect.anything() } } },
            },
          },
        },
      });
      if (route.records) continue;
      expect(document).not.toMatchObject({
        paths: { [`/v1${route.path}`]: { [route.method.toLowerCase()]: { responses: { "503": {} } } } },
      });
    }
    expect(document).not.toMatchObject({
      paths: {
        "/v1/projects/{project}/feed": {
          get: { responses: { "200": { content: { "application/json": {} } } } },
        },
      },
    });
  });

  it("names the raw event StoredEvent and says it is the log's own shape, which may gain fields", () => {
    expect(document).toMatchObject({
      components: {
        schemas: {
          StoredEvent: {
            description:
              "An event as the log records it: its envelope, which says who caused it and when, and what happened. It is the log's own shape and not a promise of the API: it may gain fields, and a client reads those it knows.",
            type: "object",
            required: ["meta", "body"],
          },
        },
      },
    });
  });

  it("describes a problem with the type that names its kind", () => {
    expect(document).toMatchObject({
      components: {
        schemas: {
          Problem: {
            type: "object",
            required: ["type", "title", "status", "detail"],
            properties: { type: { type: "string" }, title: { type: "string" }, detail: { type: "string" } },
          },
        },
      },
    });
  });

  it("says what each route for reading this boros and for following its work does", () => {
    const summaries = Object.fromEntries(ROUTES.map((route) => [route.id, route.summary]));
    expect(summaries).toMatchObject({
      describeService:
        "Says what this boros is: the version of its code, since when it serves, how many streams are under way and how many reached the trunk in the last day, the bounds of its policy, and the troubles that are open.",
      readQuota:
        "Says how much of the plan of each runtime is used, without spending any of it. A runtime with no quota that boros can read says so.",
      listProjects:
        "Lists the projects that this boros works on, each with what a screen draws with and nothing of the machine.",
      listStreams:
        "Lists the streams of a project, in the order they were created, each with what a card shows, and the cursor to follow them from on the feed.",
      followProject:
        "Follows the work of a project on a line that stays open: every event of the project, in the order it was recorded, as one message of text/event-stream whose id is the cursor to come back with. A line that starts with a colon carries nothing and says the line is alive.",
    });
    expect(document).toMatchObject({
      paths: {
        "/v1/service": { get: { operationId: "describeService", summary: summaries["describeService"] } },
      },
    });
  });

  it("describes what each of those routes answers", () => {
    const answered = (path: string, required: string[]) => ({
      paths: {
        [path]: {
          get: { responses: { "200": { content: { "application/json": { schema: { required } } } } } },
        },
      },
    });
    expect(document).toMatchObject(answered("/v1/projects", ["projects"]));
    expect(document).toMatchObject(answered("/v1/quota", ["runtimes"]));
    expect(document).toMatchObject(answered("/v1/projects/{project}/streams", ["cursor", "streams"]));
    expect(document).toMatchObject(
      answered("/v1/service", [
        "version",
        "servingSince",
        "at",
        "projects",
        "underWay",
        "merged",
        "mergedOverHours",
        "policy",
        "troubles",
      ]),
    );
    // How long ago the last pass ended is left out until one has, so it is described but not required.
    expect(document).toMatchObject({
      paths: {
        "/v1/service": {
          get: {
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: { properties: { lastPassEndedMsAgo: { type: "integer", minimum: 0 } } },
                  },
                },
              },
            },
          },
        },
      },
    });
  });
});
