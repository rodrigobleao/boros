import { TEST_PROJECT } from "@boros/application/testing";
import { EventMetaSchema, StreamEventSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { SubmittedSchema } from "./handlers.ts";
import { RIVAL_PROJECT, type Served, SIBLING_PROJECT, serve } from "./testing/served.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const site = `/v1/projects/${RIVAL_PROJECT.id}`;
const request = { intent: "Let readers search the catalogue by author.", stream: "search" };

const EventsSchema = z.object({
  events: z.array(z.object({ meta: EventMetaSchema, body: StreamEventSchema })),
});
const LineSchema = z
  .object({ position: z.number(), meta: z.object({ organization: z.string() }).passthrough() })
  .passthrough();

/** The lines of a trail, each one a JSON value. */
async function lines(response: Response | Promise<Response>) {
  const text = await (await response).text();
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => LineSchema.parse(JSON.parse(line)));
}

/** A request of each organization, both carried out. */
async function bothWorked(): Promise<void> {
  await served.call("ana", "POST", `${shop}/requests`, request);
  await served.call("rui", "POST", `${site}/requests`, { ...request, stream: "landing" });
  await served.work();
}

describe("what belongs to another organization", () => {
  it("is not found: its project, its streams and their events, as if they did not exist", async () => {
    await bothWorked();
    for (const path of [`${shop}/streams`, `${shop}/streams/search`, `${shop}/streams/search/events`]) {
      const response = await served.call("rui", "GET", path);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("catalogue");
    }
    expect((await served.call("rui", "POST", `${shop}/requests`, request)).status).toBe(404);
  });

  it("is not reached through the name of a stream of one's own project either", async () => {
    await bothWorked();
    const theirs = await served.call("ana", "GET", `${shop}/streams/landing`);
    expect(theirs.status).toBe(404);
    expect((await served.call("rui", "GET", `${site}/streams/search/events`)).status).toBe(404);
  });

  it("keeps its name: a stream of the same name elsewhere conflicts, and tells nothing of the other", async () => {
    await bothWorked();
    const taken = await served.call("rui", "POST", `${site}/requests`, { ...request, stream: "search" });
    expect(taken.status).toBe(409);
    expect(await taken.text()).not.toContain("acme");
  });

  it("never appears in the trail that an administrator exports", async () => {
    await bothWorked();
    const ours = await lines(served.call("aldo", "GET", "/v1/audit/events"));
    const theirs = await lines(served.call("rui", "GET", "/v1/audit/events"));
    expect(ours.length).toBeGreaterThan(0);
    expect(theirs.length).toBeGreaterThan(0);
    expect(new Set(ours.map((line) => line.meta.organization))).toEqual(new Set(["acme"]));
    expect(new Set(theirs.map((line) => line.meta.organization))).toEqual(new Set(["rival"]));
    const commands = await lines(served.call("rui", "GET", "/v1/audit/commands"));
    expect(new Set(commands.map((line) => line.meta.organization))).toEqual(new Set(["rival"]));
  });
});

describe("a stream of another project of the same organization", () => {
  it("is found only under its own project, and listed only there", async () => {
    const blog = `/v1/projects/${SIBLING_PROJECT.id}`;
    await served.call("ana", "POST", `${shop}/requests`, request);

    expect((await served.call("vera", "GET", `${shop}/streams/search`)).status).toBe(200);
    expect((await served.call("vera", "GET", `${blog}/streams/search`)).status).toBe(404);
    expect((await served.call("vera", "GET", `${blog}/streams/search/events`)).status).toBe(404);
    const listed = await (await served.call("vera", "GET", `${blog}/streams`)).json();
    expect(listed).toEqual({ streams: [] });
  });

  it("cannot be asked for by someone whose grant is on the other project", async () => {
    const blog = `/v1/projects/${SIBLING_PROJECT.id}`;
    expect((await served.call("ana", "POST", `${blog}/requests`, request)).status).toBe(403);
    expect((await served.call("ana", "GET", `${blog}/streams`)).status).toBe(403);
  });
});

describe("the history of a stream", () => {
  it("is every event of it, in order, each with who caused it", async () => {
    const { stream } = SubmittedSchema.parse(
      await (await served.call("ana", "POST", `${shop}/requests`, request)).json(),
    );
    await served.work();
    const { events } = EventsSchema.parse(
      await (await served.call("vera", "GET", `${shop}/streams/${stream}/events`)).json(),
    );
    expect(events.map((event) => event.meta.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(events[0]).toMatchObject({
      meta: { actor: { kind: "person", id: "ana" }, organization: "acme", project: "shop" },
      body: { type: "StreamOpened", intent: request.intent },
    });
    expect(events.at(-1)?.body.type).toBe("StreamMerged");
  });
});

describe("the trail of an organization", () => {
  it("gives the events in the order they were recorded, in pages that follow one another", async () => {
    await bothWorked();
    const all = await lines(served.call("aldo", "GET", "/v1/audit/events"));
    const positions = all.map((line) => line.position);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));

    const first = await lines(served.call("aldo", "GET", "/v1/audit/events?limit=3"));
    expect(first.map((line) => line.position)).toEqual(positions.slice(0, 3));
    const after = first.at(-1)?.position ?? 0;
    const second = await lines(served.call("aldo", "GET", `/v1/audit/events?after=${after}&limit=1000`));
    expect([...first, ...second].map((line) => line.position)).toEqual(positions);
  });

  it("gives every command with who sent it and what came of it, also the ones that were not taken", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.call("ana", "POST", `${shop}/requests`, request);
    const commands = await lines(served.call("aldo", "GET", "/v1/audit/commands"));
    expect(commands).toMatchObject([
      {
        meta: { actor: { kind: "person", id: "ana" } },
        stream: "search",
        type: "OpenStream",
        disposition: "accepted",
      },
      {
        meta: { actor: { kind: "person", id: "ana" } },
        stream: "search",
        type: "OpenStream",
        disposition: "rejected",
      },
    ]);
  });

  it("refuses a page that is not a number, or is larger than a page may be", async () => {
    expect((await served.call("aldo", "GET", "/v1/audit/events?after=yesterday")).status).toBe(400);
    expect((await served.call("aldo", "GET", "/v1/audit/events?limit=100000")).status).toBe(400);
    expect((await served.call("aldo", "GET", "/v1/audit/events?first=10")).status).toBe(400);
  });

  it("is given as lines of JSON, which a program that collects logs reads one by one", async () => {
    await bothWorked();
    const response = await served.call("aldo", "GET", "/v1/audit/events?limit=2");
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect((await response.text()).trimEnd().split("\n")).toHaveLength(2);
  });
});
