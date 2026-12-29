import { REPORT_DAYS_RULE, WorkReportSchema, WorkSummarySchema } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { SubmittedSchema } from "../handlers.ts";
import { ROUTES } from "../routes.ts";
import { type Served, serve } from "../testing/served.ts";
import { StreamViewSchema } from "../views.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;

/** What the API answered, read with the schema that the API promises. */
async function read<Value>(response: Response | Promise<Response>, schema: z.ZodType<Value>): Promise<Value> {
  return schema.parse(await (await response).json());
}

const ListSchema = z.object({ streams: z.array(StreamViewSchema) });

/** The parts of the document that these tests look at. */
const DocumentSchema = z.object({
  openapi: z.string(),
  info: z.object({ title: z.string(), version: z.string(), description: z.string() }),
  paths: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        operationId: z.string(),
        requestBody: z.unknown().optional(),
        responses: z.record(z.string(), z.object({ description: z.string(), content: z.unknown() })),
      }),
    ),
  ),
  components: z.object({ securitySchemes: z.record(z.string(), z.unknown()) }),
});
const request = { intent: "Let readers search the catalogue by author." };

describe("the API, to anyone", () => {
  it("says that boros is up", async () => {
    const response = await served.call(undefined, "GET", "/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "up" });
  });

  it("describes itself: every operation the server answers is in the document, and no other", async () => {
    const document = await read(served.call(undefined, "GET", "/v1/openapi.json"), DocumentSchema);
    expect(document).toMatchObject({ openapi: "3.1.0", info: { title: "boros", version: "0.5.0-test" } });
    const described = Object.entries(document.paths).flatMap(([path, operations]) =>
      Object.entries(operations).map(
        ([method, operation]) => `${method.toUpperCase()} ${path} ${operation.operationId}`,
      ),
    );
    expect(described.sort()).toEqual(
      ROUTES.map((route) => `${route.method} /v1${route.path} ${route.id}`).sort(),
    );
    expect(document.components.securitySchemes["token"]).toMatchObject({ type: "http", scheme: "bearer" });
    expect(document.info.description).toBe(
      "Ask boros for work, follow the streams that carry it out, and say what becomes of them.",
    );
    const listed = document.paths["/v1/projects/{project}/streams"]?.["get"]?.responses;
    expect(listed?.["200"]).toEqual({
      description: "The answer.",
      content: { "application/json": { schema: expect.objectContaining({ type: "object" }) } },
    });
    expect(listed?.["404"]?.description).toBe("There is no such thing here.");
    expect(Object.keys(listed ?? {}).sort()).toEqual(["200", "400", "401", "404", "409", "421", "500"]);
    expect(document.paths["/v1/projects/{project}/requests"]?.["post"]?.requestBody).toMatchObject({
      content: { "application/json": { schema: { type: "object", required: ["intent"] } } },
    });
  });

  it("says nothing else without a token, or with one it does not know", async () => {
    for (const authorization of [undefined, "Bearer boros_not-a-real-token", "Basic YW5hOnNlY3JldA=="]) {
      const response = await fetch(`${served.url}${shop}/streams`, {
        headers: authorization ? { authorization } : {},
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(response.headers.get("content-type")).toContain("application/problem+json");
      expect(await response.json()).toMatchObject({ status: 401, title: "Who is asking is not known" });
    }
  });
});

describe("a request for work", () => {
  it("is taken, planned by boros and carried out, and its stream says where the work is", async () => {
    const submitted = await served.call("ana", "POST", `${shop}/requests`, request);
    expect(submitted.status).toBe(202);
    const { stream, result } = await read(submitted, SubmittedSchema);
    expect(result).toBe("accepted");
    expect(served.woken()).toBe(1);

    const queued = await read(served.call("ana", "GET", `${shop}/streams/${stream}`), StreamViewSchema);
    expect(queued).toMatchObject({ id: stream, status: "queued", intent: request.intent, sessions: 0 });

    await served.work();
    const merged = await read(served.call("ana", "GET", `${shop}/streams/${stream}`), StreamViewSchema);
    expect(merged).toMatchObject({ id: stream, status: "merged", intent: request.intent, sessions: 2 });
    expect(merged.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(merged.usage.costMicroUsd).toBeGreaterThan(0);
    expect(merged.updatedAt).toBeGreaterThan(merged.createdAt);
  });

  it("may bring its own steps and a name for its stream", async () => {
    const steps = [{ title: "Add the search", instructions: "Expose GET /books?author=." }];
    const submitted = await served.call("ana", "POST", `${shop}/requests`, {
      ...request,
      steps,
      stream: "search",
    });
    expect(await submitted.json()).toEqual({ stream: "search", result: "accepted" });
    const view = await read(served.call("ana", "GET", `${shop}/streams/search`), StreamViewSchema);
    expect(view).toMatchObject({ status: "ready", step: 1, steps: 1, attempt: 1 });
  });

  it("is taken once when it is sent twice with the same key, and the second answer names the same stream", async () => {
    const key = { "idempotency-key": "order-1234" };
    const first = await served.call("ana", "POST", `${shop}/requests`, request, key);
    const second = await served.call("ana", "POST", `${shop}/requests`, request, key);
    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    const one = await read(first, SubmittedSchema);
    expect(await read(second, SubmittedSchema)).toEqual({ stream: one.stream, result: "duplicate" });
    expect(served.woken()).toBe(1);

    const list = await read(served.call("ana", "GET", `${shop}/streams`), ListSchema);
    expect(list.streams).toHaveLength(1);
  });

  it("is another request under another key, from the same caller", async () => {
    const one = await read(
      served.call("ana", "POST", `${shop}/requests`, request, { "idempotency-key": "order-1" }),
      SubmittedSchema,
    );
    const two = await read(
      served.call("ana", "POST", `${shop}/requests`, request, { "idempotency-key": "order-2" }),
      SubmittedSchema,
    );
    expect(two.result).toBe("accepted");
    expect(two.stream).not.toBe(one.stream);
  });

  it("is another request when another caller happens to use the same key", async () => {
    const key = { "idempotency-key": "order-1234" };
    const hers = await read(served.call("ana", "POST", `${shop}/requests`, request, key), SubmittedSchema);
    const his = await read(served.call("aldo", "POST", `${shop}/requests`, request, key), SubmittedSchema);
    expect(his.result).toBe("accepted");
    expect(his.stream).not.toBe(hers.stream);
  });

  it("is another request in another project, under the same key and from the same caller", async () => {
    const key = { "idempotency-key": "order-1234" };
    const here = await read(served.call("ana", "POST", `${shop}/requests`, request, key), SubmittedSchema);
    const there = await read(
      served.call("ana", "POST", "/v1/projects/blog/requests", request, key),
      SubmittedSchema,
    );
    expect(there.result).toBe("accepted");
    expect(there.stream).not.toBe(here.stream);
  });

  it("conflicts when it names a stream that already exists", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { ...request, stream: "search" });
    const again = await served.call("ana", "POST", `${shop}/requests`, { ...request, stream: "search" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ status: 409, detail: expect.stringContaining("search") });
  });

  it.each([
    ["a body that is not JSON", "{ not json", 400],
    ["a key that boros does not know", { ...request, priority: "high" }, 400],
    ["no intent", { steps: [{ title: "Do it", instructions: "Now." }] }, 400],
    ["a step with no instructions", { ...request, steps: [{ title: "Do it" }] }, 400],
  ])("is refused, saying where it is wrong, when it has %s", async (_what, body, status) => {
    const response = await served.call("ana", "POST", `${shop}/requests`, body);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ status, title: "The request cannot be read" });
    expect((await read(served.call("ana", "GET", `${shop}/streams`), ListSchema)).streams).toEqual([]);
  });

  it("is refused when it is not sent as JSON, or is larger than a request for work can be", async () => {
    const asText = await fetch(`${served.url}${shop}/requests`, {
      method: "POST",
      headers: { authorization: `Bearer ${served.tokens.ana}`, "content-type": "text/plain" },
      body: JSON.stringify(request),
    });
    expect(asText.status).toBe(415);

    const huge = { intent: "x", steps: [{ title: "t", instructions: "y".repeat(1_100_000) }] };
    const tooLarge = await served.call("ana", "POST", `${shop}/requests`, huge);
    expect(tooLarge.status).toBe(413);
  });
});

describe("the report of a project", () => {
  it("says how its work went, and nothing of the work of another project", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.work();

    const report = await read(served.call("ana", "GET", `${shop}/report`), WorkReportSchema);
    expect(report).toMatchObject({ streams: 2, merged: 2, open: 0, planned: 2, sessionsPerMerged: 2 });
    expect(report.usage.costMicroUsd).toBeGreaterThan(0);
    expect(report.byPolicyHash).toEqual([expect.objectContaining({ streams: 2, merged: 2 })]);
    expect(report.byBorosCommit).toEqual([expect.objectContaining({ streams: 2, merged: 2 })]);

    const none = await read(served.call("ana", "GET", "/v1/projects/blog/report"), WorkReportSchema);
    expect(none).toMatchObject({ streams: 0, merged: 0 });
    expect((await served.call("ana", "GET", `${shop}/report?days=0`)).status).toBe(400);
  });

  it("covers the streams that began in the last days, when it is told how many", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const { now } = served.app.clock;
    served.app.clock.now = () => InstantSchema.parse(now() + 2 * 86_400_000);
    await served.call("ana", "POST", `${shop}/requests`, request);

    const streamsIn = async (query: string) =>
      (await read(served.call("ana", "GET", `${shop}/report${query}`), WorkReportSchema)).streams;
    expect([await streamsIn(""), await streamsIn("?days=1"), await streamsIn("?days=3")]).toEqual([2, 1, 2]);
  });
});

describe("the summary of a project", () => {
  it("lists what happened", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { ...request, stream: "search" });
    await served.work();

    const summary = await read(served.call("ana", "GET", `${shop}/summary`), WorkSummarySchema);
    expect(summary.merged).toHaveLength(1);
    expect(summary.merged[0]).toMatchObject({ stream: "search" });
    // The clock of the tests is younger than a day, so the window starts at zero.
    expect(summary.window.since).toBe(Math.max(0, summary.window.until - 86_400_000));

    const week = await read(served.call("ana", "GET", `${shop}/summary?days=7`), WorkSummarySchema);
    expect(week.window.since).toBe(Math.max(0, week.window.until - 7 * 86_400_000));
    expect((await served.call("ana", "GET", `${shop}/summary?days=0`)).status).toBe(400);
    expect((await served.call("ana", "GET", `${shop}/summary?days=x`)).status).toBe(400);
    // A fraction and a zero are refused in the words of the command line, by the report as by the summary.
    for (const asked of ["summary?days=0.5", "summary?days=0", "report?days=0.5", "report?days=0"]) {
      const wrong = await served.call("ana", "GET", `${shop}/${asked}`);
      expect(await wrong.json(), asked).toMatchObject({ status: 400, detail: `days: ${REPORT_DAYS_RULE}` });
    }
    expect((await served.call("ana", "GET", `${shop}/summary?other=1`)).status).toBe(400);
  });

  it("covers the last day when it is not told how many, on a boros that is older than that", async () => {
    const dayMs = 86_400_000;
    const old = await serve({ startMs: 3 * dayMs });
    try {
      const day = await read(old.call("ana", "GET", `${shop}/summary`), WorkSummarySchema);
      expect(day.window.until - day.window.since).toBe(dayMs);
      const two = await read(old.call("ana", "GET", `${shop}/summary?days=2`), WorkSummarySchema);
      expect(two.window.until - two.window.since).toBe(2 * dayMs);
    } finally {
      await old.close();
    }
  });

  it("is refused to a caller with no token", async () => {
    expect((await served.call(undefined, "GET", `${shop}/summary`)).status).toBe(401);
  });
});

describe("what a caller gets", () => {
  it("is the same with any token that works: boros has one owner", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { ...request, stream: "search" });
    expect((await served.call("aldo", "GET", `${shop}/streams/search`)).status).toBe(200);
    expect((await served.call("aldo", "POST", `${shop}/streams/search/cancel`, {})).status).toBe(200);
  });

  it("is nothing on a path that does not exist, or with a method the path does not take", async () => {
    expect((await served.call("ana", "GET", "/v1/nowhere")).status).toBe(404);
    expect((await served.call("ana", "GET", "/v1/audit/events")).status).toBe(404);
    expect((await served.call("ana", "DELETE", `${shop}/streams`)).status).toBe(405);
    const missing = await served.call("ana", "GET", `${shop}/streams/no-such-stream`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ title: "Not found", detail: "There is no stream here." });
    expect((await served.call("ana", "GET", "/v1/projects/no-such-project/streams")).status).toBe(404);
  });
});

describe("an unexpected failure of boros", () => {
  it("is told to the caller as a failure, with nothing of the inside, and is reported", async () => {
    served.app.store.transaction = () => Promise.reject(new Error("the disk at /var/lib/boros is full"));
    const response = await served.call("ana", "GET", `${shop}/streams`);
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).not.toContain("/var/lib/boros");
    expect(JSON.parse(body)).toMatchObject({ status: 500, title: "boros failed" });
    expect(served.failures).toHaveLength(1);
  });
});
