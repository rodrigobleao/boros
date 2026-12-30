import { createServer, type Server } from "node:http";
import {
  DrainEndedNoticeSchema,
  NoticeSchema,
  ProjectConfigSchema,
  QueueStopNoticeSchema,
} from "@boros/application";
import {
  DRAIN_ENDED_NOTICE,
  describeNotifier,
  MERGED_NOTICE,
  PARKED_NOTICE,
  QUEUE_STOP_NOTICE,
} from "@boros/application/testing";
import { afterEach, describe, expect, it } from "vitest";
import { WebhookNotifier } from "../webhook-notifier.ts";

const servers: Server[] = [];
afterEach(async () => {
  const open = servers.splice(0).filter((server) => server.listening);
  await Promise.all(open.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

const listen = (server: Server, port: number) =>
  new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

const shop = (notices?: object) =>
  ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository: "/repositories/shop.git",
    ...(notices ? { notices } : {}),
  });

/** A receiver on loopback that keeps the bodies it took, and answers with the status it is given. */
async function receiver() {
  const taken: string[] = [];
  const answer = { status: 204 };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (answer.status < 300) taken.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(answer.status);
      response.end();
    });
  });
  servers.push(server);
  await listen(server, 0);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The receiver has no port.");
  return { server, port: address.port, url: `http://127.0.0.1:${address.port}/notices`, taken, answer };
}

describeNotifier("a webhook on loopback", async () => {
  const { server, port, url, taken, answer } = await receiver();
  return {
    notifier: new WebhookNotifier({}),
    project: shop({ url }),
    silent: shop(),
    notices: { merged: MERGED_NOTICE, parked: PARKED_NOTICE },
    toldOfNoStream: true,
    delivered: () =>
      taken.map((body) => {
        const sent: unknown = JSON.parse(body);
        for (const schema of [QueueStopNoticeSchema, DrainEndedNoticeSchema]) {
          const ofNoStream = schema.safeParse(sent);
          if (ofNoStream.success) return { id: ofNoStream.data.id, kind: ofNoStream.data.kind };
        }
        const { id, ending } = NoticeSchema.parse(sent);
        return { id, ending };
      }),
    refuse: () => {
      answer.status = 503;
    },
    // Nothing listens on the port any more, so a notice posted there is refused at once.
    away: () => new Promise<void>((resolve) => server.close(() => resolve())),
    restore: async () => {
      answer.status = 204;
      if (!server.listening) await listen(server, port);
    },
  };
});

// The suite asks only what the port promises. A webhook that takes the document of boros owes more:
// the whole notice in each body, and one post for each time a notice is announced.
describe("a webhook on loopback, for a project that takes the document of boros", () => {
  it("posts the whole notice exactly as it was sent, with its usage and without the fields left out", async () => {
    const { url, taken } = await receiver();
    const notifier = new WebhookNotifier({});
    await notifier.announce(shop({ url }), MERGED_NOTICE);
    await notifier.announce(shop({ url }), PARKED_NOTICE);

    expect(taken).toHaveLength(2);
    const [first, second] = taken.map((body): unknown => JSON.parse(body));
    expect(first).toEqual(MERGED_NOTICE);
    expect(first).toMatchObject({
      usage: MERGED_NOTICE.usage,
      commit: MERGED_NOTICE.commit,
      at: MERGED_NOTICE.at,
    });
    expect(second).toEqual(PARKED_NOTICE);
    expect(second).toMatchObject({ reason: "attempts_exhausted", detail: PARKED_NOTICE.detail });
    expect(second).not.toHaveProperty("commit");
  });

  it("posts the whole notice of a stopped queue exactly as it was sent, told apart by its kind", async () => {
    const { url, taken } = await receiver();
    await new WebhookNotifier({}).announce(shop({ url }), QUEUE_STOP_NOTICE);
    expect(taken.map((body): unknown => JSON.parse(body))).toEqual([
      {
        kind: "queue_stopped",
        id: "stop-1",
        organization: "acme",
        project: "shop",
        since: 1_766_000_000_000,
        gate: "install",
        firstLines: "ended by a signal, with exit code 134\nAborted",
        streams: [
          { stream: "books", lastRun: { kind: "answered", answer: "The model of a book is in place." } },
          { stream: "maps", lastRun: { kind: "none_started" } },
        ],
      },
    ]);
    expect(MERGED_NOTICE).not.toHaveProperty("kind");
  });

  it("posts the whole notice of a drain that ended its work exactly as it was sent, told apart by its kind", async () => {
    const { url, taken } = await receiver();
    await new WebhookNotifier({}).announce(shop({ url }), DRAIN_ENDED_NOTICE);
    expect(taken.map((body): unknown => JSON.parse(body))).toEqual([
      {
        kind: "drain_ended",
        id: "order-1",
        scope: { kind: "project", organization: "acme", project: "shop" },
        since: 1_766_000_000_000,
        endedAt: 1_766_000_600_000,
        streamsWaiting: 2,
        goOnWith: "boros go",
      },
    ]);
  });

  it("posts a notice sent twice twice, with the same id", async () => {
    const { url, taken } = await receiver();
    const notifier = new WebhookNotifier({});
    await notifier.announce(shop({ url }), MERGED_NOTICE);
    await notifier.announce(shop({ url }), MERGED_NOTICE);

    expect(taken.map((body): unknown => JSON.parse(body))).toEqual([MERGED_NOTICE, MERGED_NOTICE]);
  });
});

describe("a webhook on loopback, for a project that takes its notices as chat messages", () => {
  // The port says that a notice carries an id so that whoever receives it twice can tell. A chat
  // message is only `{ text }`, so the id is at the end of its text.
  it("posts a chat message that carries the id of its notice, so a repeat can be told", async () => {
    const { url, taken } = await receiver();
    const notice = NoticeSchema.parse({
      id: "effect-1",
      organization: "acme",
      project: "shop",
      stream: "books",
      ending: "merged",
      commit: "a".repeat(40),
      sessions: 1,
      usage: {
        inputTokens: 1,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 1,
        costMicroUsd: 1,
        durationMs: 1,
        turns: 1,
      },
      at: 1_766_000_000_000,
    });
    const notifier = new WebhookNotifier({});
    await notifier.announce(shop({ url, format: "chat" }), notice);
    await notifier.announce(shop({ url, format: "chat" }), notice);

    expect(taken).toHaveLength(2);
    for (const body of taken) expect(body).toContain(notice.id);
  });
});
