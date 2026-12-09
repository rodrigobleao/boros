import { describe, expect, it } from "vitest";
import { MemoryKeyStore } from "./keys";
import { type Forward, isSessionToken, KeyProxy, type Serve, targetUrl } from "./proxy";

const KEY = "sk-test-0123456789abcdef";
const endpoint = {
  baseUrl: "https://api.example.com/v1",
  urlEnv: "EXAMPLE_BASE_URL",
  tokenEnv: "EXAMPLE_API_KEY",
};

/** A listener that never opens a port (heart tests must not listen). */
const noPort: Serve = async () => ({ url: "http://127.0.0.1:7999", close: () => {} });

interface Sent {
  url: string;
  headers: Headers;
  body: string;
}

async function proxy(opts: { keys?: Record<string, string>; status?: number } = {}) {
  const sent: Sent[] = [];
  const forward: Forward = async (url, init) => {
    const body = init.body ? await new Response(init.body).text() : "";
    sent.push({ url, headers: new Headers(init.headers), body });
    return new Response(JSON.stringify({ ok: true }), {
      status: opts.status ?? 200,
      headers: { "content-type": "application/json", "content-encoding": "gzip" },
    });
  };
  const p = new KeyProxy({
    keys: new MemoryKeyStore(opts.keys ?? { "remote-a": KEY }),
    forward,
    serve: noPort,
  });
  await p.listen();
  return { p, sent };
}

const call = (p: KeyProxy, headers: Record<string, string>, path = "/messages", body = '{"q":1}') =>
  p.handle(new Request(`http://127.0.0.1:7999${path}`, { method: "POST", headers, body }));

describe("the API key proxy", () => {
  it("swaps a session's token for the key and forwards over HTTPS to the entry's base URL", async () => {
    const { p, sent } = await proxy();
    const grant = p.issue("s1", "remote-a", endpoint);
    const res = await call(p, { "x-api-key": grant.token, "content-type": "application/json" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://api.example.com/v1/messages");
    expect(sent[0]?.headers.get("x-api-key")).toBe(KEY);
    expect(sent[0]?.body).toBe('{"q":1}');
  });

  it("puts the key back in a bearer authorization header when the token came that way", async () => {
    const { p, sent } = await proxy();
    const grant = p.issue("s1", "remote-a", endpoint);
    await call(p, { authorization: `Bearer ${grant.token}` }, "/chat/completions?x=1");
    expect(sent[0]?.url).toBe("https://api.example.com/v1/chat/completions?x=1");
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("gives the runtime its URL and a random session token, never the key", async () => {
    const { p } = await proxy();
    const a = p.issue("s1", "remote-a", endpoint);
    const b = p.issue("s2", "remote-a", endpoint);
    expect(a.url).toBe("http://127.0.0.1:7999");
    expect(isSessionToken(a.token)).toBe(true);
    expect(a.token).not.toBe(b.token);
    expect(JSON.stringify([a, b])).not.toContain(KEY);
  });

  it("answers 401 without forwarding a request with no token", async () => {
    const { p, sent } = await proxy();
    expect((await call(p, {})).status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("answers 401 without forwarding a request with an unknown token", async () => {
    const { p, sent } = await proxy();
    p.issue("s1", "remote-a", endpoint);
    expect((await call(p, { "x-api-key": `boros-${"0".repeat(64)}` })).status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("answers 401 without forwarding once the session's token is revoked", async () => {
    const { p, sent } = await proxy();
    const grant = p.issue("s1", "remote-a", endpoint);
    p.revoke("s1");
    expect((await call(p, { "x-api-key": grant.token })).status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("revokes a session's earlier token when it gets a new one", async () => {
    const { p, sent } = await proxy();
    const old = p.issue("s1", "remote-a", endpoint);
    p.issue("s1", "remote-a", endpoint);
    expect((await call(p, { "x-api-key": old.token })).status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("refuses a missing key with 401 and reports it as rejected", async () => {
    const { p, sent } = await proxy({ keys: {} });
    const grant = p.issue("s1", "remote-a", endpoint);
    const res = await call(p, { "x-api-key": grant.token });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("boros key set remote-a");
    expect(sent).toEqual([]);
    expect(p.takeRejected("s1")).toBe(true);
    expect(p.takeRejected("s1")).toBe(false);
  });

  it("reports a key the provider refuses as rejected", async () => {
    const { p } = await proxy({ status: 401 });
    const grant = p.issue("s1", "remote-a", endpoint);
    expect((await call(p, { "x-api-key": grant.token })).status).toBe(401);
    expect(p.takeRejected("s1")).toBe(true);
  });

  it("issues no token before it listens", () => {
    const p = new KeyProxy({ keys: new MemoryKeyStore() });
    expect(() => p.issue("s1", "remote-a", endpoint)).toThrow(/not running/);
  });
});

describe("targetUrl", () => {
  it("keeps the base URL's host and path and appends the request's", () => {
    expect(targetUrl("https://api.example.com/v1/", "http://127.0.0.1:1/messages?a=b")).toBe(
      "https://api.example.com/v1/messages?a=b",
    );
  });

  it("never leaves the base URL's host", () => {
    expect(targetUrl("https://api.example.com", "http://127.0.0.1:1//evil.com/x")).toBe(
      "https://api.example.com//evil.com/x",
    );
    expect(targetUrl("https://api.example.com/v1", "http://evil.com/x")).toBe("https://api.example.com/v1/x");
  });

  it("refuses a base URL that is not HTTPS", () => {
    expect(targetUrl("http://api.example.com", "http://127.0.0.1:1/x")).toBeNull();
  });
});
