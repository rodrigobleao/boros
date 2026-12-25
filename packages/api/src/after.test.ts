import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Served, SIBLING_PROJECT, serve } from "./testing/served.ts";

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
