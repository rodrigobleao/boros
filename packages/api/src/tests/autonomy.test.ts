import { WorkSummarySchema } from "@boros/application";
import { openOwn, TEST_PROJECT } from "@boros/application/testing";
import { EventMetaSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Served, serve } from "../testing/served.ts";
import { StreamViewSchema } from "../views.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
  // Every stream of these tests changes a file of secrets, which the default policy does not let in.
  served.app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const intent = "Add the settings of production.";

const HistorySchema = z.object({
  events: z.array(z.object({ meta: EventMetaSchema, body: z.record(z.string(), z.unknown()) })),
});

/** The parts of the document that say what a request for work may name. */
const DocumentSchema = z.object({
  paths: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({ summary: z.string(), requestBody: z.unknown().optional(), responses: z.unknown() }),
    ),
  ),
});

const CardDocumentSchema = z.object({
  components: z.object({
    schemas: z.object({
      Card: z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()) }),
    }),
  }),
});

async function viewOf(stream: string) {
  return StreamViewSchema.parse(await (await served.call("ana", "GET", `${shop}/streams/${stream}`)).json());
}

describe("a request for work that says, through the API, up to which tier its change enters the trunk by itself", () => {
  it("reaches the trunk with the change that parks the same request when it names none", async () => {
    const named = await served.call("ana", "POST", `${shop}/requests`, {
      intent,
      stream: "named",
      autonomy: "T3",
    });
    const plain = await served.call("ana", "POST", `${shop}/requests`, { intent, stream: "plain" });
    expect([named.status, plain.status]).toEqual([202, 202]);
    await served.work();

    expect(await viewOf("named")).toMatchObject({ status: "merged" });
    expect(await viewOf("plain")).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      stoppedAt: "integrating",
      detail:
        "The change is T3, above the T2 that this request lets into the trunk by itself. .env.production is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
    });
    const history = HistorySchema.parse(
      await (await served.call("ana", "GET", `${shop}/streams/named/events`)).json(),
    );
    expect(history.events[0]?.body).toEqual({ type: "StreamOpened", intent, autonomy: "T3" });
  });

  it("is refused when it names a tier that there is not, and then no stream is opened", async () => {
    const wrong = await served.call("ana", "POST", `${shop}/requests`, {
      intent,
      stream: "wrong",
      autonomy: "T4",
    });
    expect(wrong.status).toBe(400);
    expect((await served.call("ana", "GET", `${shop}/streams/wrong`)).status).toBe(404);
  });

  it("is described in the document of the API: the field, its four tiers, and that it may be left out", async () => {
    const document = DocumentSchema.parse(
      await (await served.call(undefined, "GET", "/v1/openapi.json")).json(),
    );
    const submit = document.paths["/v1/projects/{project}/requests"]?.["post"];
    expect(submit?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: {
            required: ["intent"],
            properties: { autonomy: { type: "string", enum: ["T0", "T1", "T2", "T3"] } },
          },
        },
      },
    });
    expect(submit?.summary).toBe(
      "Asks for work in a project. With `autonomy`, the request says up to which tier its change enters the trunk by itself, and the policy says it when left out. With `after`, the stream does not start before the streams it names are in the trunk, and is parked when one of them ends anywhere else, until each of them is on its way again or in the trunk; a name that is no other stream of the project is not found, and nothing is recorded. With `replaces`, the request names one stream of the project that was cancelled or told to stop, and every stream that waits on that one waits on the new one from then on; any other name is refused, and so is a request that comes after the stream it replaces or after one that waits on it, and nothing is recorded. With an Idempotency-Key header, the same request sent twice is taken once.",
    );
  });
});

/** The card of a stream as the API sends it, before any schema could add or drop a key. */
const CardsSchema = z.object({ streams: z.array(z.record(z.string(), z.unknown())) });

async function cardsOf(stream: string) {
  const alone = z
    .record(z.string(), z.unknown())
    .parse(await (await served.call("ana", "GET", `${shop}/streams/${stream}`)).json());
  const board = CardsSchema.parse(await (await served.call("ana", "GET", `${shop}/streams`)).json());
  return [alone, board.streams.find((card) => card["id"] === stream)];
}

describe("the card of a stream, as the API shows it", () => {
  it("says up to which tier its request lets the change into the trunk, when the request named one", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { intent, stream: "named", autonomy: "T1" });
    await served.work();
    for (const card of await cardsOf("named")) expect(card).toHaveProperty("autonomy", "T1");
  });

  it("has no such key when the request named no tier, nor when boros opened the stream for itself", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { intent, stream: "plain" });
    await openOwn(served.app, StreamIdSchema.parse("own"), ["Two steps failed at their first run."]);
    await served.work();
    for (const stream of ["plain", "own"]) {
      const cards = await cardsOf(stream);
      expect(cards).toHaveLength(2);
      for (const card of cards) {
        expect(card).toHaveProperty("id", stream);
        expect(card).not.toHaveProperty("autonomy");
      }
    }
  });

  it("is described in the document of the API with the tier as a field that may be left out", async () => {
    const document = CardDocumentSchema.parse(
      await (await served.call(undefined, "GET", "/v1/openapi.json")).json(),
    );
    const card = document.components.schemas.Card;
    expect(card.properties["autonomy"]).toEqual({ type: "string", enum: ["T0", "T1", "T2", "T3"] });
    expect(card.required).toContain("id");
    expect(card.required).not.toContain("autonomy");
  });
});

describe("what the API says of a change that ended above what its request lets into the trunk", () => {
  it("lists it in the summary apart from what stopped, with the commit that its stream keeps", async () => {
    await served.call("ana", "POST", `${shop}/requests`, { intent, stream: "plain" });
    await served.work();
    const { head } = await viewOf("plain");

    const summary = WorkSummarySchema.parse(
      await (await served.call("ana", "GET", `${shop}/summary`)).json(),
    );
    expect(summary.stopped).toEqual([]);
    expect(summary.aboveAutonomy).toMatchObject([{ stream: "plain", intent, head, tier: "T3" }]);
    expect(summary.waitingForOwner).toMatchObject([{ kind: "authorization", stream: "plain", commit: head }]);
  });

  it("says so in the words of each operation that speaks of it", async () => {
    const document = DocumentSchema.parse(
      await (await served.call(undefined, "GET", "/v1/openapi.json")).json(),
    );
    const summaryOf = (path: string, method: string) =>
      document.paths[`/v1/projects/{project}${path}`]?.[method]?.summary;
    expect(summaryOf("/streams/{stream}/resume", "post")).toBe(
      "Takes a parked stream up again from where it stopped, whatever it spent. Not one whose change is above what its request lets into the trunk, which authorize lets in.",
    );
    expect(summaryOf("/streams/{stream}/authorize", "post")).toBe(
      "Lets into the trunk, afterwards, a change that ended above what its request lets in. When a commit is named, only if it is the one that the stream keeps. boros never waits for this.",
    );
    expect(summaryOf("/summary", "get")).toContain(
      "Lists first what waits for the owner of a project now, whatever the days, and then what boros did over the last days: what reached the trunk",
    );
    expect(summaryOf("/summary", "get")).toContain(
      "what stopped and why, what ended above what its request lets into the trunk, what the planners took for granted",
    );
  });
});
