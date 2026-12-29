import { TEST_PROJECT } from "@boros/application/testing";
import { EventMetaSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Served, SIBLING_PROJECT, serve } from "../testing/served.ts";
import { StreamViewSchema } from "../views.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const search = `${shop}/streams/search`;
const request = { intent: "Let readers search the catalogue by author.", stream: "search" };
const ProblemSchema = z.object({ title: z.string(), status: z.number(), detail: z.string() });
const HistorySchema = z.object({
  events: z.array(z.object({ meta: EventMetaSchema, body: z.object({ type: z.string() }) })),
});

async function viewIn(response: Response | Promise<Response>) {
  return StreamViewSchema.parse(await (await response).json());
}

async function problemIn(response: Response | Promise<Response>) {
  return ProblemSchema.parse(await (await response).json());
}

/** A stream whose change holds a secret: done, read by a reviewer, and parked above what its request lets in. */
async function endedAboveAutonomy(): Promise<string> {
  served.app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await served.call("ana", "POST", `${shop}/requests`, request);
  await served.work();
  const view = await viewIn(served.call("ana", "GET", search));
  expect(view).toMatchObject({ status: "parked", reason: "needs_authorization", stoppedAt: "integrating" });
  return view.head ?? "";
}

describe("stopping a stream through the API", () => {
  it("parks it, says where it stopped, and tells whoever works that something changed", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const woken = served.woken();
    const stopped = await served.call("ana", "POST", `${search}/cancel`, { why: "The feature was dropped." });

    expect(stopped.status).toBe(200);
    expect(await viewIn(stopped)).toMatchObject({
      id: "search",
      status: "parked",
      reason: "cancelled",
      detail: "The feature was dropped.",
      stoppedAt: "queued",
      cancelledBy: { kind: "person", id: "ana" },
    });
    expect(served.woken()).toBe(woken + 1);
    await served.work();
    expect((await viewIn(served.call("ana", "GET", search))).status).toBe("parked");
    expect(served.app.world.log).toEqual([]);
  });

  it("is taken once when the same order is sent twice under one key", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const key = { "idempotency-key": "stop-the-search" };
    const first = await served.call("ana", "POST", `${search}/cancel`, {}, key);
    const second = await served.call("ana", "POST", `${search}/cancel`, {}, key);

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await viewIn(second)).toMatchObject({ status: "parked", reason: "cancelled" });
    // Without the key it is another order, and a stream that is cancelled already takes it with no change.
    const again = await served.call("ana", "POST", `${search}/cancel`, {});
    expect(again.status).toBe(200);
    expect(await viewIn(again)).toMatchObject({ status: "parked", reason: "cancelled" });
    const history = HistorySchema.parse(await (await served.call("ana", "GET", `${search}/events`)).json());
    expect(history.events.filter(({ body }) => body.type === "StreamParked")).toHaveLength(1);
  });

  it("is another order when the same key comes with another word", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const key = { "idempotency-key": "the-search" };
    expect((await served.call("ana", "POST", `${search}/cancel`, {}, key)).status).toBe(200);
    const resumed = await served.call("ana", "POST", `${search}/resume`, undefined, key);
    expect(resumed.status).toBe(200);
    expect((await viewIn(resumed)).status).toBe("queued");
  });

  it("is refused, with the reason, for a stream that is over", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.work();
    const refused = await served.call("ana", "POST", `${search}/cancel`, {});
    expect(refused.status).toBe(409);
    expect((await problemIn(refused)).detail).toBe("The stream is not waiting for this. It is merged.");
  });

  it("needs a token: a caller with none stops nothing", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    expect((await served.call(undefined, "POST", `${search}/cancel`, {})).status).toBe(401);
    expect((await viewIn(served.call("ana", "GET", search))).status).toBe("queued");
  });

  it("reaches no stream of another project, and none that does not exist", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const elsewhere = [
      served.call("aldo", "POST", `/v1/projects/${SIBLING_PROJECT.id}/streams/search/cancel`, {}),
      served.call("ana", "POST", `${shop}/streams/no-such-stream/cancel`, {}),
    ];
    expect((await Promise.all(elsewhere)).map((response) => response.status)).toEqual([404, 404]);
    expect((await viewIn(served.call("ana", "GET", search))).status).toBe("queued");
  });
});

describe("taking a stream up again through the API", () => {
  it("puts it back where it stopped, and the work goes on to the trunk", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const cancelled = await served.call("aldo", "POST", `${search}/cancel`, {});
    expect((await viewIn(cancelled)).cancelledBy).toEqual({ kind: "person", id: "aldo" });
    const woken = served.woken();

    const resumed = await served.call("ana", "POST", `${search}/resume`);
    expect(resumed.status).toBe(200);
    const card = await viewIn(resumed);
    expect(card.status).toBe("queued");
    expect(card).not.toHaveProperty("cancelledBy");
    expect(served.woken()).toBe(woken + 1);
    await served.work();
    expect((await viewIn(served.call("ana", "GET", search))).status).toBe("merged");
  });

  it("is refused for a stream that is not parked, and for one whose change is above what its request lets in", async () => {
    await endedAboveAutonomy();
    const refused = await served.call("ana", "POST", `${search}/resume`);
    expect(refused.status).toBe(409);
    expect((await problemIn(refused)).detail).toBe(
      "The change of the stream is above what its request lets into the trunk by itself. Taking the stream up again does not let it in: authorize does, unless the stream was cancelled, and then only a new request does. It is parked.",
    );
  });
});

describe("letting into the trunk, through the API, a change that ended above what its request lets in", () => {
  it("takes a token: a caller with none lets nothing in", async () => {
    await endedAboveAutonomy();
    expect((await served.call(undefined, "POST", `${search}/authorize`, {})).status).toBe(401);
    expect((await viewIn(served.call("ana", "GET", search))).status).toBe("parked");
  });

  it("sends the commit that the stream kept to the trunk, and the record says who let it in", async () => {
    const head = await endedAboveAutonomy();
    const let_in = await served.call("aldo", "POST", `${search}/authorize`, { commit: head });
    expect(let_in.status).toBe(200);
    expect(await viewIn(let_in)).toMatchObject({ status: "integrating", head });
    await served.work();
    expect(await viewIn(served.call("ana", "GET", search))).toMatchObject({
      status: "merged",
      commit: head,
    });

    const history = HistorySchema.parse(await (await served.call("ana", "GET", `${search}/events`)).json());
    const authorized = history.events.find((event) => event.body.type === "StreamAuthorized");
    expect(authorized?.meta.actor).toEqual({ kind: "person", id: "aldo" });
  });

  it("is refused when the commit that is named is not the one that the stream keeps", async () => {
    await endedAboveAutonomy();
    const another = "e".repeat(40);
    const refused = await served.call("aldo", "POST", `${search}/authorize`, { commit: another });
    expect(refused.status).toBe(409);
    expect((await problemIn(refused)).detail).toBe(
      "The commit that was named is not the one that the stream keeps. It is parked.",
    );
    expect(
      (await served.call("aldo", "POST", `${search}/authorize`, { commit: "not a commit" })).status,
    ).toBe(400);
  });
});
