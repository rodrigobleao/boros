import { WorkReportSchema, WorkSummarySchema } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { SubmittedSchema } from "./handlers.ts";
import { ROUTES } from "./routes.ts";
import { type Served, serve } from "./testing/served.ts";
import { StreamViewSchema } from "./views.ts";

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
  info: z.object({ title: z.string(), version: z.string() }),
  paths: z.record(
    z.string(),
    z.record(z.string(), z.object({ operationId: z.string(), requestBody: z.unknown().optional() })),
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

  it("is another request when another caller happens to use the same key", async () => {
    const key = { "idempotency-key": "order-1234" };
    const hers = await read(served.call("ana", "POST", `${shop}/requests`, request, key), SubmittedSchema);
    const his = await read(served.call("aldo", "POST", `${shop}/requests`, request, key), SubmittedSchema);
    expect(his.result).toBe("accepted");
    expect(his.stream).not.toBe(hers.stream);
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
  it("says how its work went, to anyone who may read the project", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.work();

    const report = await read(served.call("vera", "GET", `${shop}/report`), WorkReportSchema);
    expect(report).toMatchObject({ streams: 2, merged: 2, open: 0, planned: 2, sessionsPerMerged: 2 });
    expect(report.usage.costMicroUsd).toBeGreaterThan(0);

    const none = await read(served.call("vera", "GET", "/v1/projects/blog/report"), WorkReportSchema);
    expect(none).toMatchObject({ streams: 0, merged: 0 });
    expect((await served.call("vera", "GET", `${shop}/report?days=0`)).status).toBe(400);
    expect((await served.call("rui", "GET", `${shop}/report`)).status).toBe(404);
  });
});

describe("the summary of a project", () => {
  it("lists what happened, to anyone who may read the project", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { ...request, stream: "search" });
    await served.work();

    const summary = await read(served.call("vera", "GET", `${shop}/summary`), WorkSummarySchema);
    expect(summary.merged).toHaveLength(1);
    expect(summary.merged[0]).toMatchObject({ stream: "search" });
    // The clock of the tests is younger than a day, so the window starts at zero.
    expect(summary.window.since).toBe(Math.max(0, summary.window.until - 86_400_000));

    const week = await read(served.call("vera", "GET", `${shop}/summary?days=7`), WorkSummarySchema);
    expect(week.window.since).toBe(Math.max(0, week.window.until - 7 * 86_400_000));
    expect((await served.call("vera", "GET", `${shop}/summary?days=0`)).status).toBe(400);
    expect((await served.call("vera", "GET", `${shop}/summary?days=x`)).status).toBe(400);
    expect((await served.call("vera", "GET", `${shop}/summary?other=1`)).status).toBe(400);
  });

  it("covers the last day when it is not told how many, on a boros that is older than that", async () => {
    const dayMs = 86_400_000;
    const old = await serve(3 * dayMs);
    try {
      const day = await read(old.call("vera", "GET", `${shop}/summary`), WorkSummarySchema);
      expect(day.window.until - day.window.since).toBe(dayMs);
      const two = await read(old.call("vera", "GET", `${shop}/summary?days=2`), WorkSummarySchema);
      expect(two.window.until - two.window.since).toBe(2 * dayMs);
    } finally {
      await old.close();
    }
  });

  it("is refused to a caller who may not see the project", async () => {
    expect((await served.call("rui", "GET", `${shop}/summary`)).status).toBe(404);
    expect((await served.call(undefined, "GET", `${shop}/summary`)).status).toBe(401);
  });
});

describe("what a caller may do", () => {
  it("is to look, and not to ask, with the role of a viewer", async () => {
    expect((await served.call("vera", "GET", `${shop}/streams`)).status).toBe(200);
    const asked = await served.call("vera", "POST", `${shop}/requests`, request);
    expect(asked.status).toBe(403);
    expect(await asked.json()).toMatchObject({ status: 403, title: "The caller may not do this" });
  });

  it("is to read the trail of the organization only with a grant over all of it", async () => {
    expect((await served.call("ana", "GET", "/v1/audit/events")).status).toBe(403);
    expect((await served.call("sara", "GET", "/v1/audit/events")).status).toBe(403);
    expect((await served.call("aldo", "GET", "/v1/audit/events")).status).toBe(200);
    expect((await served.call("aldo", "GET", "/v1/audit/commands")).status).toBe(200);
  });

  it("is nothing on a path that does not exist, or with a method the path does not take", async () => {
    expect((await served.call("ana", "GET", "/v1/nowhere")).status).toBe(404);
    expect((await served.call("ana", "DELETE", `${shop}/streams`)).status).toBe(405);
    expect((await served.call("ana", "GET", `${shop}/streams/no-such-stream`)).status).toBe(404);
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
