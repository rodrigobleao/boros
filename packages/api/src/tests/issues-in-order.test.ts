import { OpenIssuesInOrderSchema, orderOpenIssues } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Served, serve } from "../testing/served.ts";

const PATH = `/v1/projects/${TEST_PROJECT.id}/issues/order`;

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

describe("the order of the open issues, as the API answers it", () => {
  it("is what the command shows, whole, and reading it asks no agent and gives no work", async () => {
    const response = await served.call("ana", "GET", PATH);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual(JSON.parse(JSON.stringify(await orderOpenIssues(served.app, TEST_PROJECT))));
    const { state, weights } = OpenIssuesInOrderSchema.parse(body);
    expect(state).toEqual({ kind: "not_asked" });
    expect(weights).toEqual(served.app.policy.issueOrder);
    expect(served.woken()).toBe(0);
    expect(served.app.world.requests).toEqual([]);
    expect(await served.app.store.transaction((tx) => tx.streams())).toEqual([]);
  });

  it("is refused without a token, and nothing can be sent to it", async () => {
    expect((await served.call(undefined, "GET", PATH)).status).toBe(401);
    expect((await served.call("ana", "POST", PATH, {})).status).toBe(405);
    expect(served.woken()).toBe(0);
  });
});
