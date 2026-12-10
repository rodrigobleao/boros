import { describe, expect, it } from "vitest";
import { type ClientClock, type ClientLimits, RateBudgetError } from "./client";
import { GitHub } from "./github";

/** A clock whose sleeps pass at once, moving time forward. */
function fakeClock(start = 1_000_000): ClientClock & { slept: number[] } {
  let now = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
  };
}

interface Sent {
  method: string;
  path: string;
  at: number;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/** A GitHub answered by `answer` (in order of arrival), recording each request and the fake time it was sent at. */
function github(
  answer: (sent: Sent, index: number) => Response | Promise<Response>,
  limits: Partial<ClientLimits> = {},
) {
  const clock = fakeClock();
  const sent: Sent[] = [];
  let inFlight = 0;
  let overlapped = false;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const request = { method: init?.method ?? "GET", path: url.pathname, at: clock.now() };
    sent.push(request);
    inFlight++;
    if (inFlight > 1) overlapped = true;
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return await answer(request, sent.length - 1);
    } finally {
      inFlight--;
    }
  };
  const all: ClientLimits = { writeSpacingMs: 0, rateLimitRetries: 3, readReserve: 0, ...limits };
  const gh = GitHub.withToken("test", fetch, { limits: () => all, clock });
  return { gh, sent, clock, overlapped: () => overlapped };
}

const ok = () => json({ id: 1 }, 201);
const pr = () => json({ merged: false, state: "open" });

describe("the GitHub client queue", () => {
  it("delays the whole queue after a 403 with retry-after, then sends the request again", async () => {
    const { gh, sent, clock } = github((_s, i) =>
      i === 0
        ? json({ message: "You have exceeded a secondary rate limit" }, 403, { "retry-after": "30" })
        : ok(),
    );
    const start = clock.now();
    await Promise.all([gh.comment("o/r", 1, "first"), gh.pullRequestState("o/r", 2)]);
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([
      "POST /repos/o/r/issues/1/comments",
      "POST /repos/o/r/issues/1/comments",
      "GET /repos/o/r/pulls/2",
    ]);
    // The retry and the request queued behind it both waited the 30 s GitHub asked for.
    expect(sent[1]?.at).toBeGreaterThanOrEqual(start + 30_000);
    expect(sent[2]?.at).toBeGreaterThanOrEqual(start + 30_000);
  });

  it("gives the caller GitHub's error once the rate-limit retries are spent", async () => {
    const { gh, sent } = github(() => json({ message: "rate limit" }, 429, { "retry-after": "1" }), {
      rateLimitRetries: 2,
    });
    await expect(gh.comment("o/r", 1, "x")).rejects.toMatchObject({ status: 429 });
    expect(sent).toHaveLength(3);
  });

  it("waits for the reset when the rate limit is exhausted", async () => {
    let reset = 0;
    const { gh, sent, clock } = github((_s, i) => {
      if (i === 0) reset = Math.floor(clock.now() / 1000) + 120;
      return i === 0
        ? json({ message: "API rate limit exceeded" }, 403, {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          })
        : pr();
    });
    await gh.pullRequestState("o/r", 2);
    expect(sent[1]?.at).toBeGreaterThanOrEqual(reset * 1000);
  });

  it("passes a 403 that is not a rate limit to the caller at once", async () => {
    const { gh, sent } = github(() => json({ message: "Resource not accessible by integration" }, 403));
    await expect(gh.comment("o/r", 1, "x")).rejects.toMatchObject({ status: 403 });
    expect(sent).toHaveLength(1);
  });

  it("sends one request at a time", async () => {
    const { gh, overlapped, sent } = github((s) => (s.method === "GET" ? pr() : ok()));
    await Promise.all([
      gh.pullRequestState("o/r", 1),
      gh.pullRequestState("o/r", 2),
      gh.comment("o/r", 3, "x"),
      gh.pullRequestState("o/r", 4),
    ]);
    expect(sent).toHaveLength(4);
    expect(overlapped()).toBe(false);
  });

  it("spaces writes apart, never reads", async () => {
    const { gh, sent } = github((s) => (s.method === "GET" ? pr() : ok()), { writeSpacingMs: 1_000 });
    await Promise.all([gh.comment("o/r", 1, "a"), gh.comment("o/r", 1, "b")]);
    await Promise.all([gh.pullRequestState("o/r", 1), gh.pullRequestState("o/r", 2)]);
    const [a, b, r1, r2] = sent.map((s) => s.at);
    expect((b ?? 0) - (a ?? 0)).toBeGreaterThanOrEqual(1_000);
    expect(r2).toBe(r1);
  });

  it("sends queued writes before queued reads", async () => {
    const { gh, sent } = github((s) => (s.method === "GET" ? pr() : ok()));
    await Promise.all([
      gh.pullRequestState("o/r", 1),
      gh.pullRequestState("o/r", 2),
      gh.comment("o/r", 3, "x"),
    ]);
    // The first read was already on its way; the write overtakes the second.
    expect(sent.map((s) => s.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("refuses reads while the rate budget is down to the reserve, and still sends writes", async () => {
    const { gh, clock, sent } = github(
      (s) =>
        json(
          s.method === "GET" ? { merged: false, state: "open" } : { id: 1 },
          s.method === "GET" ? 200 : 201,
          {
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "40",
            "x-ratelimit-reset": String(Math.floor(clock.now() / 1000) + 600),
            "x-ratelimit-resource": "core",
          },
        ),
      { readReserve: 100 },
    );
    await gh.pullRequestState("o/r", 1);
    expect(gh.client.queue.budget().core).toMatchObject({ limit: 5000, remaining: 40 });
    await expect(gh.pullRequestState("o/r", 2)).rejects.toBeInstanceOf(RateBudgetError);
    await gh.comment("o/r", 3, "x");
    expect(sent.map((s) => s.method)).toEqual(["GET", "POST"]);
  });
});
