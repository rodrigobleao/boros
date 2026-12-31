import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Served, SIBLING_PROJECT, serve } from "../testing/served.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const requestsOf = (project: string) => `/v1/projects/${project}/requests`;
const shop = requestsOf(TEST_PROJECT.id);
const maps = `/v1/projects/${TEST_PROJECT.id}/streams/maps`;
const intent = "Sell maps in the shop.";
const EventsSchema = z.object({ events: z.array(z.object({ body: z.unknown() })) });

describe("a request for work that names, through the API, the streams it comes after", () => {
  it("opens a stream that says so in its first event", async () => {
    await served.call("ana", "POST", shop, { intent, stream: "books" });
    const asked = await served.call("ana", "POST", shop, { intent, stream: "maps", after: ["books"] });
    expect(asked.status).toBe(202);
    const { events } = EventsSchema.parse(await (await served.call("ana", "GET", `${maps}/events`)).json());
    expect(events.map(({ body }) => body)).toEqual([{ type: "StreamOpened", intent, after: ["books"] }]);
  });

  it.each([
    { named: "no stream", name: "nowhere" },
    { named: "its own stream", name: "maps" },
    { named: "a stream of another project", name: "posts" },
  ])("is told which name is not found when it names $named, and opens nothing", async ({ name }) => {
    await served.call("ana", "POST", requestsOf(SIBLING_PROJECT.id), { intent, stream: "posts" });
    const wokenBefore = served.woken();

    const refused = await served.call("ana", "POST", shop, { intent, stream: "maps", after: [name] });

    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({
      type: "urn:boros:problem:not-found",
      title: "Not found",
      status: 404,
      detail: `There is no stream ${name} that this request may come after here.`,
    });
    expect(served.woken()).toBe(wokenBefore);
    expect((await served.call("ana", "GET", maps)).status).toBe(404);
  });
});

describe("a request for work that says, through the API, on which commit of the trunk its plan was made", () => {
  it("is refused, and then no stream is opened", async () => {
    const steps = [{ title: "Add the model", instructions: "Create the book model." }];
    const plannedOn = "4c7e1a90b2d35f68a1c04e7b9d2f6358a0b1c7de";
    const refused = await served.call("ana", "POST", shop, { intent, stream: "planned", steps, plannedOn });
    expect(refused.status).toBe(400);
    const opened = await served.call("ana", "GET", `/v1/projects/${TEST_PROJECT.id}/streams/planned`);
    expect(opened.status).toBe(404);
  });
});

describe("a request for work that says, through the API, which cancelled stream it replaces", () => {
  const books = `/v1/projects/${TEST_PROJECT.id}/streams/books`;
  const steps = [{ title: "Add the model", instructions: "Create the book model." }];
  const askAgain = (more: object) =>
    served.call("ana", "POST", shop, { intent, stream: "books-again", replaces: "books", ...more });

  beforeEach(async () => {
    await served.call("ana", "POST", shop, { intent, stream: "books", steps });
    await served.call("ana", "POST", shop, { intent, stream: "maps", after: ["books"] });
    await served.call("ana", "POST", shop, { intent, stream: "pens", after: ["maps"] });
  });

  async function expectRefused(more: object, status: number, kind: string, detail: string): Promise<void> {
    const wokenBefore = served.woken();
    const refused = await askAgain(more);
    expect(refused.status).toBe(status);
    expect(await refused.json()).toMatchObject({ type: `urn:boros:problem:${kind}`, status, detail });
    expect(served.woken()).toBe(wokenBefore);
    const opened = await served.call("ana", "GET", `/v1/projects/${TEST_PROJECT.id}/streams/books-again`);
    expect(opened.status).toBe(404);
  }

  it("is taken, and those that waited on the old one say in their events that they wait on the new one", async () => {
    await served.call("ana", "POST", `${books}/cancel`, {});
    const wokenBefore = served.woken();

    const asked = await askAgain({});

    expect(asked.status).toBe(202);
    expect(await asked.json()).toEqual({ stream: "books-again", result: "accepted" });
    expect(served.woken()).toBe(wokenBefore + 1);
    const { events } = EventsSchema.parse(await (await served.call("ana", "GET", `${maps}/events`)).json());
    expect(events.map(({ body }) => body)).toEqual([
      { type: "StreamOpened", intent, after: ["books"] },
      { type: "AfterReplaced", replaced: "books", replacement: "books-again" },
    ]);
  });

  it("is told that a stream of no name here, or of another project, is not found", async () => {
    await served.call("ana", "POST", requestsOf(SIBLING_PROJECT.id), { intent, stream: "posts" });
    await served.call("ana", "POST", `/v1/projects/${SIBLING_PROJECT.id}/streams/posts/cancel`, {});
    for (const replaces of ["nowhere", "posts"]) {
      const detail = `There is no stream ${replaces} that this request may replace here.`;
      await expectRefused({ replaces }, 404, "not-found", detail);
    }
  });

  it("is told that a stream that nobody cancelled is not replaced", async () => {
    const detail = "This request may not replace books, which was neither cancelled nor told to stop.";
    await expectRefused({}, 409, "conflict", detail);
  });

  it("is told which name in after is the one it replaces, or waits on that one", async () => {
    await served.call("ana", "POST", `${books}/cancel`, {});
    await expectRefused(
      { after: ["books"] },
      409,
      "conflict",
      "This request may not replace books and come after books.",
    );
    await expectRefused(
      { after: ["pens"] },
      409,
      "conflict",
      "This request may not replace books and come after pens, which waits on books itself or through other streams.",
    );
  });

  it.each([
    { where: "this project", taken: "maps" },
    { where: "another project", taken: "posts" },
  ])("is still told that its name is taken when a stream of $where has it", async ({ taken }) => {
    await served.call("ana", "POST", requestsOf(SIBLING_PROJECT.id), { intent, stream: "posts" });
    await served.call("ana", "POST", `${books}/cancel`, {});
    const refused = await askAgain({ stream: taken });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      type: "urn:boros:problem:conflict",
      detail: `There is already a stream named ${taken}. Choose another name, or leave the name out.`,
    });
  });
});
