import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BoardSchema } from "../handlers.ts";
import { ROUTES } from "../routes.ts";
import { type Served, serve } from "../testing/served.ts";

let served: Served;
let provedItself: boolean;
beforeEach(async () => {
  provedItself = true;
  served = await serve({ takesOrders: () => provedItself });
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const search = `${shop}/streams/search`;
const request = { intent: "Let readers search the catalogue by author.", stream: "search" };
const key = { "idempotency-key": "order-1234" };

const PROBLEM = {
  type: "urn:boros:problem:version-on-trial",
  title: "This version is still proving itself",
  status: 503,
  detail:
    "This version of boros is still proving itself, and until it has, it takes nothing that it would have to record. Nothing was recorded. Send the same request again in some minutes.",
};

async function askForSearch(): Promise<void> {
  expect((await served.call("ana", "POST", `${shop}/requests`, request)).status).toBe(202);
}

async function cancelSearch(): Promise<void> {
  await askForSearch();
  expect((await served.call("ana", "POST", `${search}/cancel`, {})).status).toBe(200);
}

async function endSearchAboveItsAutonomy(): Promise<void> {
  served.app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await askForSearch();
  await served.work();
}

const OPERATIONS = [
  { id: "submitWork", before: async () => {}, path: `${shop}/requests`, body: request, taken: 202 },
  { id: "cancelStream", before: askForSearch, path: `${search}/cancel`, body: {}, taken: 200 },
  { id: "resumeStream", before: cancelSearch, path: `${search}/resume`, body: undefined, taken: 200 },
  {
    id: "authorizeStream",
    before: endSearchAboveItsAutonomy,
    path: `${search}/authorize`,
    body: {},
    taken: 200,
  },
] as const;

async function readBoard() {
  return BoardSchema.parse(await (await served.call("ana", "GET", `${shop}/streams`)).json());
}

describe("a boros that has not proved itself yet", () => {
  for (const { id, before, path, body, taken } of OPERATIONS) {
    it(`refuses ${id} with nothing in the store, and takes the same request once it has`, async () => {
      await before();
      const [board, woken] = [await readBoard(), served.woken()];

      provedItself = false;
      const refused = await served.call("ana", "POST", path, body, key);
      expect(refused.status).toBe(503);
      expect(refused.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
      expect(refused.headers.get("retry-after")).toBe("120");
      expect(await refused.json()).toEqual(PROBLEM);
      expect(await readBoard()).toEqual(board);
      expect(served.woken()).toBe(woken);

      provedItself = true;
      expect((await served.call("ana", "POST", path, body, key)).status).toBe(taken);
      expect((await readBoard()).cursor).toBeGreaterThan(board.cursor);
      expect(served.woken()).toBe(woken + 1);
    });
  }

  it("says who is not known and which project is not there first, and reads no body", async () => {
    provedItself = false;
    const asked = [
      served.call(undefined, "POST", `${shop}/requests`, request),
      served.call("ana", "POST", "/v1/projects/no-such-project/requests", request),
      served.call("ana", "POST", `${shop}/requests`, "{ not json"),
    ];
    const answers = await Promise.all(asked);
    expect(answers.map(({ status }) => status)).toEqual([401, 404, 503]);
    expect(answers.map(({ headers }) => headers.get("retry-after"))).toEqual([null, null, "120"]);
  });

  it("answers every reading, whether it is up and the document of its API as always", async () => {
    await askForSearch();
    provedItself = false;
    const readings = ROUTES.filter(({ method, feed }) => method === "GET" && !feed);
    expect(readings).toHaveLength(11);
    for (const { id, path } of readings) {
      const filled = path.replace("{project}", TEST_PROJECT.id).replace("{stream}", "search");
      expect((await served.call("ana", "GET", `/v1${filled}`)).status, id).toBe(200);
    }
    const health = await served.call(undefined, "GET", "/healthz");
    expect([health.status, await health.json()]).toEqual([200, { status: "up" }]);
    expect((await served.call(undefined, "GET", "/v1/openapi.json")).status).toBe(200);
  });

  it("carries on its feed what was recorded before", async () => {
    await askForSearch();
    provedItself = false;
    const line = await served.follow("ana", `${shop}/feed?after=0`);
    expect(line.response.status).toBe(200);
    expect(await line.next()).toEqual({ kind: "comment" });
    expect(await line.next()).toMatchObject({ kind: "message", data: { meta: { stream: "search" } } });
    line.leave();
  });
});
