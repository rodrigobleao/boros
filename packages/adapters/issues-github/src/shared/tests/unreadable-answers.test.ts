import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { timedOut } from "../../testing/runtime.ts";
import {
  attempt,
  attemptWithoutReadingAnswer,
  CallRefused,
  call,
  callWithoutReadingAnswer,
} from "../rest.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const SECRET = "a-secret-of-the-test";
const REACH = { api: "https://api.example", token: SECRET, timeoutMs: 5_000 };
const COMMENTS = "/repos/acme/shop/issues/1/comments";
const UNREADABLE = `GitHub answered 201 to POST ${COMMENTS}, and the answer could not be read: `;

const CONNECTION_LOST = new TypeError("terminated", { cause: new Error("other side closed") });

function bodyCutBy(failure: unknown): ReadableStream<Uint8Array> {
  const pieces = [new TextEncoder().encode('{ "id": ')];
  return new ReadableStream({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.error(failure);
    },
  });
}

function bodyThatNeverEnds(signal: AbortSignal): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
    },
  });
}

function answerCallsWith(respond: (signal: AbortSignal) => Response): void {
  vi.stubGlobal("fetch", async (_address: unknown, init: { signal: AbortSignal }) => respond(init.signal));
}

const WAYS_TO_ASK = [
  { way: "call", ask: call },
  { way: "attempt", ask: attempt },
];

async function failureOfComment(ask: typeof call | typeof attempt, timeoutMs = 5_000): Promise<unknown> {
  return ask({ ...REACH, timeoutMs }, "POST", COMMENTS, "{}").then(
    (answered) => expect.fail(`It answered ${JSON.stringify(answered)}.`),
    (thrown: unknown) => thrown,
  );
}

describe.each(WAYS_TO_ASK)("a good answer whose body cannot be read, asked for by $way", ({ ask }) => {
  it.each([
    { what: "is cut while it is read", body: () => bodyCutBy(CONNECTION_LOST), why: "other side closed" },
    {
      what: "is cut and nothing says why",
      body: () => bodyCutBy(undefined),
      why: "what failed did not say why.",
    },
    { what: "is no JSON", body: () => "<html>Welcome</html>", why: "it is no JSON." },
    { what: "is JSON that ends too early", body: () => '{ "id": ', why: "it is no JSON." },
    { what: "is empty", body: () => "", why: "it is no JSON." },
    { what: "is not there", body: () => null, why: "it is no JSON." },
  ])("is an error that names the call when the body $what", async ({ body, why }) => {
    answerCallsWith(() => new Response(body(), { status: 201 }));
    const thrown = await failureOfComment(ask);
    expect(thrown).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(thrown).toHaveProperty("message", `${UNREADABLE}${why}`);
  });

  it("is an error that names the call when the time limit passes while the body is read", async () => {
    answerCallsWith((signal) => new Response(bodyThatNeverEnds(signal), { status: 201 }));
    const thrown = await failureOfComment(ask, 50);
    expect(thrown).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(thrown).toHaveProperty("message", `${UNREADABLE}${await timedOut()}`);
  });

  it("hides the secret when the failure underneath repeats it", async () => {
    const repeating = new Error(`lost ${SECRET} and ${SECRET}`);
    answerCallsWith(() => new Response(bodyCutBy(repeating), { status: 201 }));
    expect(await failureOfComment(ask)).toHaveProperty(
      "message",
      `${UNREADABLE}lost [the secret] and [the secret]`,
    );
  });

  it("repeats nothing of a body that is no JSON, where a part of the secret may be", async () => {
    answerCallsWith(() => new Response(`${SECRET} was taken`, { status: 201 }));
    expect(await failureOfComment(ask)).toHaveProperty("message", `${UNREADABLE}it is no JSON.`);
  });
});

describe("a refusal, told from a call that got no answer that can be read", () => {
  const refuseWithCutBody = () =>
    answerCallsWith(() => new Response(bodyCutBy(CONNECTION_LOST), { status: 404 }));
  const REFUSED = `GitHub answered 404 to POST ${COMMENTS}`;

  it("stays that refusal for an attempt when its body is cut", async () => {
    refuseWithCutBody();
    const outcome = await attempt(REACH, "POST", COMMENTS, "{}");
    expect(outcome).toEqual({ kind: "refused", status: 404, failure: new Error(REFUSED) });
    expect(outcome).toHaveProperty("failure.status", 404);
  });

  it("stays that refusal for a call when its body is cut, and the error holds its status", async () => {
    refuseWithCutBody();
    const thrown = await failureOfComment(call);
    expect(thrown).toBeInstanceOf(CallRefused);
    expect(thrown).not.toBeInstanceOf(ForgeGaveNoAnswer);
    expect(thrown).toHaveProperty("status", 404);
    expect(thrown).toHaveProperty("message", REFUSED);
  });

  it("holds the status and the words of GitHub, without the secret, when its body can be read", async () => {
    answerCallsWith(() => Response.json({ message: `No rights for ${SECRET}` }, { status: 403 }));
    const thrown = await failureOfComment(call);
    expect(thrown).toBeInstanceOf(CallRefused);
    expect(thrown).toHaveProperty("status", 403);
    expect(thrown).toHaveProperty(
      "message",
      `GitHub answered 403 to POST ${COMMENTS}: No rights for [the secret]`,
    );
  });

  it.each(WAYS_TO_ASK)("is not what $way fails with when no connection is made", async ({ ask }) => {
    vi.stubGlobal("fetch", async () => Promise.reject(new Error(`no way to ${SECRET}`)));
    const thrown = await failureOfComment(ask);
    expect(thrown).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(thrown).not.toBeInstanceOf(CallRefused);
    expect(thrown).toHaveProperty(
      "message",
      `GitHub gave no answer to POST ${COMMENTS}: no way to [the secret]`,
    );
  });
});

describe("a refusal, told from a GitHub that gave no answer by its status and its headers", () => {
  const answerWith = (status: number, message: string, headers: Record<string, string> = {}) =>
    answerCallsWith(() => Response.json({ message }, { status, headers }));

  it.each(WAYS_TO_ASK)(
    "is no answer to $way from the first status of a failure of GitHub on",
    async ({ ask }) => {
      answerWith(500, "Away");
      expect(await failureOfComment(ask)).toStrictEqual(
        new ForgeGaveNoAnswer(`GitHub answered 500 to POST ${COMMENTS}: Away`),
      );
    },
  );

  it.each([301, 401, 404, 422, 428, 430, 499])(
    "is a refusal with %s, whatever it says of a limit",
    async (status) => {
      answerWith(status, "API rate limit exceeded", { "retry-after": "60", "x-ratelimit-remaining": "0" });
      expect(await failureOfComment(call)).toBeInstanceOf(CallRefused);
    },
  );

  it.each([
    { why: "says in how long to ask again", message: "No", headers: { "retry-after": "0" } },
    { why: "says that no requests are left", message: "No", headers: { "x-ratelimit-remaining": "0" } },
    { why: "says that the limit was passed", message: "API rate limit exceeded", headers: {} },
    {
      why: "says so past the words that are repeated",
      message: `${"x".repeat(300)} Rate\nLimit`,
      headers: {},
    },
  ])("is no answer with 403 when it $why", async ({ message, headers }) => {
    answerWith(403, message, headers);
    expect(await failureOfComment(call)).toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it("is a refusal with 403 while requests are left and nothing speaks of a limit", async () => {
    answerWith(403, "Resource not accessible", { "x-ratelimit-remaining": "10" });
    expect(await failureOfComment(call)).toBeInstanceOf(CallRefused);
  });
});

describe("a write whose answer nobody reads", () => {
  const write = () => attemptWithoutReadingAnswer(REACH, "POST", COMMENTS, "{}");

  const bodyBrokenAlready = () =>
    new ReadableStream<Uint8Array>({ start: (controller) => controller.error(CONNECTION_LOST) });

  it.each([
    { what: "is cut in the middle", body: () => bodyCutBy(CONNECTION_LOST) },
    { what: "was cut before it was looked at", body: bodyBrokenAlready },
    { what: "is empty", body: () => "" },
    { what: "is not there", body: () => null },
    { what: "is no JSON", body: () => "<html>Welcome</html>" },
  ])("is done once GitHub gave a good status, when the body $what", async ({ body }) => {
    answerCallsWith(() => new Response(body(), { status: 201 }));
    expect(await write()).toStrictEqual({ kind: "taken" });
    await expect(callWithoutReadingAnswer(REACH, "POST", COMMENTS, "{}")).resolves.toBeUndefined();
  });

  it("lets go of a body that never ends, and does not wait for it", async () => {
    const cancel = vi.fn();
    answerCallsWith(() => new Response(new ReadableStream({ cancel }), { status: 201 }));
    expect(await write()).toStrictEqual({ kind: "taken" });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("sends what it is given, and no body when it is given none", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (address: unknown, { method, body }: RequestInit) => {
      sent.push({ address, method, body });
      return new Response(null, { status: 201 });
    });
    await callWithoutReadingAnswer(REACH, "PATCH", COMMENTS, '{"state":"closed"}');
    await attemptWithoutReadingAnswer(REACH, "POST", COMMENTS);
    await expect(attempt(REACH, "GET", COMMENTS)).rejects.toThrow(ForgeGaveNoAnswer);
    const address = `https://api.example${COMMENTS}`;
    expect(sent).toStrictEqual([
      { address, method: "PATCH", body: '{"state":"closed"}' },
      { address, method: "POST", body: null },
      { address, method: "GET", body: null },
    ]);
  });

  it("is refused, or got no answer, as a call that is read", async () => {
    answerCallsWith(() => Response.json({ message: "No rights" }, { status: 403 }));
    const refusal = `GitHub answered 403 to POST ${COMMENTS}: No rights`;
    expect(await write()).toEqual({ kind: "refused", status: 403, failure: new Error(refusal) });
    const thrown = callWithoutReadingAnswer(REACH, "POST", COMMENTS, "{}");
    await expect(thrown).rejects.toBeInstanceOf(CallRefused);
    await expect(thrown).rejects.toThrow(new Error(refusal));

    answerCallsWith(() => Response.json({ message: "Away" }, { status: 503 }));
    await expect(write()).rejects.toThrow(ForgeGaveNoAnswer);
  });
});
