import { takeIn } from "@boros/application";
import { FakeInbox, FakeRecords, waitingRequest } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { EventSchema } from "./routes.ts";
import { type Served, SIBLING_PROJECT, serve } from "./testing/served.ts";
import { BLOG as blog, COMMENT, SHOP as shop } from "./testing/watching.ts";
import { StreamViewSchema } from "./views.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const ISSUE = { address: "https://github.com/acme/blog/issues/12", number: 12 };

/** What the document of the API says that a card holds: its parts, and the ones that are always there. */
const DescribedSchema = z.object({
  properties: z.record(z.string(), z.unknown()),
  required: z.array(z.string()),
});

/** The part of a document that a path of keys leads to. Nothing, where the path leads nowhere. */
function at(document: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>(
    (part, key) => (typeof part === "object" && part !== null ? Reflect.get(part, key) : undefined),
    document,
  );
}

/** A card as the API answers it: the text that came, and the same read with the schema that the API promises. */
async function card(path: string) {
  const response = await served.call("ana", "GET", path);
  expect(response.status).toBe(200);
  const sent: unknown = await response.json();
  return { sent, read: StreamViewSchema.parse(sent) };
}

/** Asks for work under a name in a project, and carries it out to the trunk. */
async function carriedOut(project: string, stream: string): Promise<void> {
  const request = { intent: "Sell books.", stream, steps: [{ title: "Add it", instructions: "Do it." }] };
  expect((await served.call("ana", "POST", `${project}/requests`, request)).status).toBe(202);
  await served.work();
}

/** Someone asks for work in the issue of the blog, and boros takes it in. */
async function askedInAnIssue(): Promise<string> {
  const { inbox } = served.app;
  if (!(inbox instanceof FakeInbox)) throw new Error("The inbox of the tests is another one.");
  const request = { ...waitingRequest(12, "Sell maps"), askedIn: ISSUE };
  inbox.ask(SIBLING_PROJECT, request);
  expect(await takeIn(served.app, SIBLING_PROJECT)).toEqual({ opened: [request.stream], problems: [] });
  return request.stream;
}

describe("the card of a stream, as to where it is seen outside boros", () => {
  it("names where its pull request is, once the record of its change was opened, as the forge gave it", async () => {
    await carriedOut(blog, "search");
    const { sent, read } = await card(`${blog}/streams/search`);

    expect(read.status).toBe("merged");
    expect(read.record).toStrictEqual({ address: "https://forge.test/records/search" });
    expect(read).not.toHaveProperty("askedIn");
    // Nothing of the card is left out by the schema that describes it.
    expect(read).toStrictEqual(sent);
  });

  it("names the number of its pull request when the forge numbers them, in the list as in the card", async () => {
    const { records } = served.app;
    if (!(records instanceof FakeRecords)) throw new Error("The forge of the tests is another one.");
    records.placeOf = () => ({ address: "https://github.com/acme/blog/pull/7", number: 7 });
    await carriedOut(blog, "search");

    const { read } = await card(`${blog}/streams/search`);
    expect(read.record).toStrictEqual({ address: "https://github.com/acme/blog/pull/7", number: 7 });
    const listed = await served.call("ana", "GET", `${blog}/streams`);
    const { streams } = z.object({ streams: z.array(StreamViewSchema) }).parse(await listed.json());
    expect(streams.map((stream) => stream.record)).toStrictEqual([read.record]);
  });

  it("names where its issue is, when its work was asked in one, from its first event on", async () => {
    const stream = await askedInAnIssue();
    const { sent, read } = await card(`${blog}/streams/${stream}`);

    expect(read.status).toBe("queued");
    expect(read.askedIn).toStrictEqual(ISSUE);
    expect(read).not.toHaveProperty("record");
    expect(read).toStrictEqual(sent);
  });

  it("names both for a stream that an issue asked for and that has a pull request", async () => {
    const stream = await askedInAnIssue();
    await served.work();
    const { sent, read } = await card(`${blog}/streams/${stream}`);

    expect(read.status).toBe("merged");
    expect(read.askedIn).toStrictEqual(ISSUE);
    expect(read.record).toStrictEqual({ address: `https://forge.test/records/${stream}` });
    expect(read).toStrictEqual(sent);
  });

  it("has neither key for a stream of a project with no pull requests that was asked through the API", async () => {
    await carriedOut(shop, "search");
    const { sent, read } = await card(`${shop}/streams/search`);

    expect(read.status).toBe("merged");
    expect(sent).not.toHaveProperty("record");
    expect(sent).not.toHaveProperty("askedIn");
    expect(Object.keys(read)).not.toContain("record");
    expect(Object.keys(read)).not.toContain("askedIn");
  });

  it("is refused by its schema with a place that is no address of the web", () => {
    const { shape } = StreamViewSchema;
    const nowhere = { address: "javascript:alert(1)", number: 7 };
    expect(shape.record.safeParse(nowhere).success).toBe(false);
    expect(shape.askedIn.safeParse(nowhere).success).toBe(false);
    expect(shape.record.safeParse(ISSUE).success).toBe(true);
    expect(shape.askedIn.safeParse(undefined).success).toBe(true);
  });

  it("is described in the document of the API with both places, each an address of the web and a number", async () => {
    const response = await served.call(undefined, "GET", "/v1/openapi.json");
    const shown = ["get", "responses", "200", "content", "application/json", "schema"];
    const card = at(await response.json(), ["paths", "/v1/projects/{project}/streams/{stream}", ...shown]);
    const { properties, required } = DescribedSchema.parse(card);
    const place = {
      type: "object",
      properties: {
        address: { type: "string", format: "uri", maxLength: 2000 },
        number: { type: "integer", exclusiveMinimum: 0 },
      },
      required: ["address"],
    };

    expect(properties["record"]).toMatchObject(place);
    expect(properties["askedIn"]).toMatchObject(place);
    expect(required).toContain("status");
    expect(required).not.toContain("record");
    expect(required).not.toContain("askedIn");
  });
});

describe("the event that says where the record of a change is seen", () => {
  it("is among the events of its stream, and travels on the feed like any other", async () => {
    const line = await served.follow("ana", `${blog}/feed`);
    try {
      expect(await line.next()).toEqual(COMMENT);
      await carriedOut(blog, "search");
      const history = await served.call("ana", "GET", `${blog}/streams/search/events`);
      const { events } = z.object({ events: z.array(EventSchema) }).parse(await history.json());
      const recorded = events.filter((event) => event.body.type === "ChangeRecorded");
      expect(recorded.map((event) => event.body)).toStrictEqual([
        { type: "ChangeRecorded", record: { address: "https://forge.test/records/search" } },
      ]);

      const carried: unknown[] = [];
      while (carried.length < events.length) {
        const block = await line.next();
        if (block?.kind === "message") carried.push(block.data);
      }
      expect(carried).toStrictEqual(events);
      expect(carried).toContainEqual(recorded[0]);
    } finally {
      line.leave();
    }
  });
});
