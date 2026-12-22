import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { RIVAL_PROJECT, type Served, SIBLING_PROJECT, serve } from "./testing/served.ts";
import { StreamViewSchema } from "./views.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const search = `${shop}/streams/search`;
const request = { intent: "Let readers search the catalogue by author.", stream: "search" };
const ProblemSchema = z.object({ title: z.string(), status: z.number(), detail: z.string() });

async function viewIn(response: Response | Promise<Response>) {
  return StreamViewSchema.parse(await (await response).json());
}

async function problemIn(response: Response | Promise<Response>) {
  return ProblemSchema.parse(await (await response).json());
}

/** A stream whose change holds a secret: done, read by a reviewer, and waiting to be let in. */
async function heldForAuthorization(): Promise<string> {
  served.app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await served.call("ana", "POST", `${shop}/requests`, request);
  await served.work();
  const view = await viewIn(served.call("vera", "GET", search));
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
    });
    expect(served.woken()).toBe(woken + 1);
    await served.work();
    expect((await viewIn(served.call("vera", "GET", search))).status).toBe("parked");
    expect(served.app.world.log).toEqual([]);
  });

  it("is taken once when the same order is sent twice under one key", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const key = { "idempotency-key": "stop-the-search" };
    const first = await served.call("ana", "POST", `${search}/cancel`, {}, key);
    const second = await served.call("ana", "POST", `${search}/cancel`, {}, key);

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await viewIn(second)).toMatchObject({ status: "parked", reason: "cancelled" });
    const again = await served.call("ana", "POST", `${search}/cancel`, {});
    expect(again.status).toBe(409);
    expect((await problemIn(again)).detail).toBe("The stream is not waiting for this. It is parked.");
  });

  it("is refused, with the reason, for a stream that is over", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.work();
    const refused = await served.call("ana", "POST", `${search}/cancel`, {});
    expect(refused.status).toBe(409);
    expect((await problemIn(refused)).detail).toBe("The stream is not waiting for this. It is merged.");
  });

  it("needs the right to ask for work: someone who only looks may not", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    expect((await served.call("vera", "POST", `${search}/cancel`, {})).status).toBe(403);
    expect((await served.call(undefined, "POST", `${search}/cancel`, {})).status).toBe(401);
    expect((await viewIn(served.call("vera", "GET", search))).status).toBe("queued");
  });

  it("reaches no stream of another organization or of another project, and none that does not exist", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    const elsewhere = [
      served.call("rui", "POST", `${search}/cancel`, {}),
      served.call("rui", "POST", `/v1/projects/${RIVAL_PROJECT.id}/streams/search/cancel`, {}),
      served.call("aldo", "POST", `/v1/projects/${SIBLING_PROJECT.id}/streams/search/cancel`, {}),
      served.call("ana", "POST", `${shop}/streams/no-such-stream/cancel`, {}),
    ];
    expect((await Promise.all(elsewhere)).map((response) => response.status)).toEqual([404, 404, 404, 404]);
    expect((await viewIn(served.call("vera", "GET", search))).status).toBe("queued");
  });
});

describe("taking a stream up again through the API", () => {
  it("puts it back where it stopped, and the work goes on to the trunk", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    await served.call("ana", "POST", `${search}/cancel`, {});
    const woken = served.woken();

    const resumed = await served.call("ana", "POST", `${search}/resume`);
    expect(resumed.status).toBe(200);
    expect((await viewIn(resumed)).status).toBe("queued");
    expect(served.woken()).toBe(woken + 1);
    await served.work();
    expect((await viewIn(served.call("vera", "GET", search))).status).toBe("merged");
  });

  it("is refused for a stream that is not parked, and for one that waits for an authorization", async () => {
    await heldForAuthorization();
    const refused = await served.call("ana", "POST", `${search}/resume`);
    expect(refused.status).toBe(409);
    expect((await problemIn(refused)).detail).toBe(
      "The stream waits for an authorization, and taking it up again is not one. It is parked.",
    );
  });
});

describe("letting a held change into the trunk through the API", () => {
  it("takes an administrator of the project: whoever only asks for work may not", async () => {
    await heldForAuthorization();
    expect((await served.call("ana", "POST", `${search}/authorize`, {})).status).toBe(403);
    expect((await served.call("vera", "POST", `${search}/authorize`, {})).status).toBe(403);
    expect((await served.call("rui", "POST", `${search}/authorize`, {})).status).toBe(404);
    expect((await viewIn(served.call("vera", "GET", search))).status).toBe("parked");
  });

  it("sends the commit that waited to the trunk, and the record says who let it in", async () => {
    const head = await heldForAuthorization();
    const let_in = await served.call("sara", "POST", `${search}/authorize`, { commit: head });
    expect(let_in.status).toBe(200);
    expect(await viewIn(let_in)).toMatchObject({ status: "integrating", head });
    await served.work();
    expect(await viewIn(served.call("vera", "GET", search))).toMatchObject({
      status: "merged",
      commit: head,
    });

    const trail = await (await served.call("aldo", "GET", "/v1/audit/commands")).text();
    const authorized = trail.split("\n").find((line) => line.includes("AuthorizeStream"));
    expect(JSON.parse(authorized ?? "{}")).toMatchObject({
      type: "AuthorizeStream",
      disposition: "accepted",
      meta: { actor: { kind: "person", id: "sara" } },
    });
  });

  it("is refused when the commit that is named is not the one that waits", async () => {
    await heldForAuthorization();
    const another = "e".repeat(40);
    const refused = await served.call("sara", "POST", `${search}/authorize`, { commit: another });
    expect(refused.status).toBe(409);
    expect((await problemIn(refused)).detail).toBe(
      "The commit that was named is not the one that waits. It is parked.",
    );
    expect(
      (await served.call("sara", "POST", `${search}/authorize`, { commit: "not a commit" })).status,
    ).toBe(400);
  });
});
