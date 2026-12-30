import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { type Notice, NoticeSchema, ProjectConfigSchema } from "@boros/application";
import { DRAIN_ENDED_NOTICE, QUEUE_STOP_NOTICE } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatMessageOf } from "../chat-message.ts";
import { writeEndOfDrainForChat } from "../drain-message.ts";
import { writeQueueStopForChat } from "../queue-stop-message.ts";
import { DATE_HEADER, SIGNATURE_HEADER, signatureOf, WebhookNotifier } from "../webhook-notifier.ts";

type Received = {
  readonly body: string;
  readonly date: string | undefined;
  readonly signature: string | undefined;
  readonly type: string | undefined;
};

let server: Server;
let url: string;
let received: Received[];
let answerWith: number;

beforeEach(async () => {
  received = [];
  answerWith = 204;
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const signature = request.headers[SIGNATURE_HEADER];
      const date = request.headers[DATE_HEADER];
      received.push({
        body: Buffer.concat(chunks).toString("utf8"),
        date: typeof date === "string" ? date : undefined,
        signature: typeof signature === "string" ? signature : undefined,
        type: request.headers["content-type"],
      });
      // Asked to go elsewhere once: a client that follows comes back for `/elsewhere`, and is counted.
      const elsewhere = answerWith === 302 && request.url === "/notices";
      const status = answerWith === 302 && !elsewhere ? 204 : answerWith;
      response.writeHead(status, elsewhere ? { location: "/elsewhere" } : {});
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The receiver has no port.");
  url = `http://127.0.0.1:${address.port}/notices`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const notice: Notice = NoticeSchema.parse({
  id: "effect-1",
  organization: "acme",
  project: "shop",
  stream: "books",
  ending: "merged",
  intent: "Sell books.",
  commit: "a".repeat(40),
  sessions: 2,
  usage: {
    inputTokens: 10,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 5,
    costMicroUsd: 100,
    durationMs: 9,
    turns: 2,
  },
  at: 1_766_000_000_000,
});

/** What a receiver computes by hand, without boros: the HMAC of `<date>.<body>`. */
const hmacOf = (text: string, secret: string) =>
  `sha256=${createHmac("sha256", secret).update(text).digest("hex")}`;

const shop = (notices?: object) =>
  ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository: "/repositories/shop.git",
    ...(notices ? { notices } : {}),
  });

describe("a notice sent to the address of a project", () => {
  it("arrives as JSON, as it is", async () => {
    await new WebhookNotifier({}).announce(shop({ url }), notice);
    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe("application/json");
    expect(JSON.parse(received[0]?.body ?? "")).toEqual(notice);
    expect(received[0]?.signature).toBeUndefined();
    expect(received[0]?.date).toBe(String(notice.at));
  });

  it("is signed with the secret of the variable that the project names, so the receiver can check it", async () => {
    const notifier = new WebhookNotifier({ SHOP_NOTICES_SECRET: "a secret" });
    await notifier.announce(shop({ url, secretVariable: "SHOP_NOTICES_SECRET" }), notice);
    const [got] = received;
    expect(got?.signature).toBe(signatureOf(got?.date ?? "", got?.body ?? "", "a secret"));
    expect(got?.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(got?.signature).not.toBe(signatureOf(got?.date ?? "", got?.body ?? "", "another secret"));
  });

  it("carries its date in a header, and is signed over that date and the body together", async () => {
    const notifier = new WebhookNotifier({ SHOP_NOTICES_SECRET: "a secret" });
    await notifier.announce(shop({ url, secretVariable: "SHOP_NOTICES_SECRET" }), notice);
    const [got] = received;
    const body = got?.body ?? "";
    expect(DATE_HEADER).toBe("x-boros-timestamp");
    expect(got?.date).toBe(String(notice.at));
    expect(got?.signature).toBe(hmacOf(`${notice.at}.${body}`, "a secret"));
    expect(got?.signature).not.toBe(signatureOf(String(notice.at + 1), body, "a secret"));
    expect(got?.signature).not.toBe(hmacOf(body, "a secret"));
  });

  it("is not sent unsigned when the secret it should be signed with is missing", async () => {
    const notifier = new WebhookNotifier({});
    await expect(
      notifier.announce(shop({ url, secretVariable: "SHOP_NOTICES_SECRET" }), notice),
    ).rejects.toThrow("SHOP_NOTICES_SECRET");
    expect(received).toEqual([]);
  });

  it("fails, to be tried again, when the receiver refuses it", async () => {
    answerWith = 503;
    await expect(new WebhookNotifier({}).announce(shop({ url }), notice)).rejects.toThrow("answered 503");
  });

  it("does not follow the receiver to another address", async () => {
    answerWith = 302;
    await expect(new WebhookNotifier({}).announce(shop({ url }), notice)).rejects.toThrow();
    expect(received).toHaveLength(1);
  });

  it("is not sent at all for a project that names no address", async () => {
    await new WebhookNotifier({}).announce(shop(), notice);
    expect(received).toEqual([]);
  });
});

describe("a notice that the project takes as a chat message", () => {
  it("arrives as JSON with one field of text", async () => {
    await new WebhookNotifier({}).announce(shop({ url, format: "chat" }), notice);
    expect(received[0]?.type).toBe("application/json");
    expect(JSON.parse(received[0]?.body ?? "")).toEqual({ text: chatMessageOf(notice) });
  });

  it("is signed over the message that was sent", async () => {
    const notifier = new WebhookNotifier({ SHOP_NOTICES_SECRET: "a secret" });
    await notifier.announce(shop({ url, format: "chat", secretVariable: "SHOP_NOTICES_SECRET" }), notice);
    const [got] = received;
    expect(got?.signature).toBe(signatureOf(got?.date ?? "", got?.body ?? "", "a secret"));
    expect(got?.signature).not.toBe(signatureOf(got?.date ?? "", JSON.stringify(notice), "a secret"));
  });

  it("carries its date in a header, and is signed over that date and the message together", async () => {
    const notifier = new WebhookNotifier({ SHOP_NOTICES_SECRET: "a secret" });
    await notifier.announce(shop({ url, format: "chat", secretVariable: "SHOP_NOTICES_SECRET" }), notice);
    const [got] = received;
    const body = got?.body ?? "";
    expect(got?.date).toBe(String(notice.at));
    expect(got?.signature).toBe(hmacOf(`${notice.at}.${body}`, "a secret"));
    expect(got?.signature).not.toBe(signatureOf(String(notice.at + 1), body, "a secret"));
    expect(got?.signature).not.toBe(hmacOf(body, "a secret"));
  });

  it("does not follow the receiver to another address", async () => {
    answerWith = 302;
    await expect(new WebhookNotifier({}).announce(shop({ url, format: "chat" }), notice)).rejects.toThrow();
    expect(received).toHaveLength(1);
  });
});

describe("the notice of a stopped queue", () => {
  it.each([
    { format: "boros", sent: QUEUE_STOP_NOTICE },
    { format: "chat", sent: { text: writeQueueStopForChat(QUEUE_STOP_NOTICE) } },
  ])(
    "is sent in the $format form with the instant of the stop as its date, signed over both",
    async ({ format, sent }) => {
      const notifier = new WebhookNotifier({ SHOP_NOTICES_SECRET: "a secret" });
      await notifier.announce(
        shop({ url, format, secretVariable: "SHOP_NOTICES_SECRET" }),
        QUEUE_STOP_NOTICE,
      );
      const [got] = received;
      const body = got?.body ?? "";
      expect(JSON.parse(body)).toEqual(sent);
      expect(got?.date).toBe("1766000000000");
      expect(got?.signature).toBe(hmacOf(`1766000000000.${body}`, "a secret"));
    },
  );
});

describe("the notice of a drain that ended its work", () => {
  it.each([
    { format: "boros", sent: DRAIN_ENDED_NOTICE },
    { format: "chat", sent: { text: writeEndOfDrainForChat(DRAIN_ENDED_NOTICE) } },
  ])(
    "is sent in the $format form with the instant its last work ended as its date, signed over both",
    async ({ format, sent }) => {
      const notifier = new WebhookNotifier({ SHOP_NOTICES_SECRET: "a secret" });
      await notifier.announce(
        shop({ url, format, secretVariable: "SHOP_NOTICES_SECRET" }),
        DRAIN_ENDED_NOTICE,
      );
      const [got] = received;
      const body = got?.body ?? "";
      expect(JSON.parse(body)).toEqual(sent);
      expect(got?.date).toBe("1766000600000");
      expect(got?.signature).toBe(hmacOf(`1766000600000.${body}`, "a secret"));
    },
  );
});

describe("the format of the notices in a project file", () => {
  it("is the document of boros when the file says nothing", () => {
    expect(shop({ url }).notices?.format).toBe("boros");
  });

  it("refuses a format that is not known", () => {
    expect(() => shop({ url, format: "email" })).toThrow();
  });
});
