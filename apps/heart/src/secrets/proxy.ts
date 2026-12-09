import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { ApiEndpoint } from "@boros/shared";
import { serve } from "@hono/node-server";
import type { KeyStore } from "./keys";

/** What the session manager uses of the proxy. */
export type ApiKeyGate = Pick<KeyProxy, "issue" | "revoke" | "hasKey" | "takeRejected">;

/** What a session's runtime gets instead of a key: the proxy's URL and its own token. */
export interface KeyGrant {
  url: string;
  token: string;
}

/** Forwards one request upstream (global fetch; tests give a fake). */
export type Forward = (url: string, init: RequestInit & { duplex?: "half" }) => Promise<Response>;

/** Listens for the proxy on 127.0.0.1 and returns its URL (tests give one that does not listen). */
export type Serve = (
  handler: (request: Request) => Promise<Response>,
) => Promise<{ url: string; close: () => void }>;

/** Headers an API key travels in, by provider: the token is looked for there and swapped for the key. */
const KEY_HEADERS = ["authorization", "x-api-key", "api-key", "x-goog-api-key"] as const;

/** Hop-by-hop and proxy headers never forwarded, either way. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

interface Grant {
  sessionId: string;
  entryId: string;
  endpoint: ApiEndpoint;
}

const TOKEN = /^boros-[0-9a-f]{64}$/;

/** Whether a value is a session token of the key proxy (kept out of the commands an agent runs). */
export function isSessionToken(value: string): boolean {
  return TOKEN.test(value);
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The default listener: Hono's node server on an ephemeral port of the loopback only. */
const loopback: Serve = (handler) =>
  new Promise((resolve, reject) => {
    const server = serve({ fetch: handler, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) =>
      resolve({ url: `http://127.0.0.1:${info.port}`, close: () => server.close() }),
    );
    server.once("error", reject);
  });

const unauthorized = (why: string) =>
  new Response(`boros key proxy: ${why}\n`, { status: 401, headers: { "content-type": "text/plain" } });

/**
 * The heart's API-key proxy (ADR 0031, HEART-57). A session on an `apiKey` AI gets a random token valid for that
 * session only; its runtime calls this proxy on 127.0.0.1 with the token where the key would go. The proxy swaps the
 * token for the entry's key from the Keychain and forwards over HTTPS to the entry's base URL, and nowhere else. A
 * missing, unknown or revoked token gets 401 and is never forwarded. Nothing here logs a key or a token.
 */
export class KeyProxy {
  /** Token hash -> its grant. */
  private readonly grants = new Map<string, Grant>();
  /** Session id -> its token's hash. */
  private readonly bySession = new Map<string, string>();
  /** Sessions whose key was missing or refused upstream since it was last asked (takeRejected). */
  private readonly rejected = new Set<string>();
  private listening: { url: string; close: () => void } | null = null;
  private readonly keys: KeyStore;
  private readonly forward: Forward;
  private readonly serve: Serve;

  constructor(opts: { keys: KeyStore; forward?: Forward; serve?: Serve }) {
    this.keys = opts.keys;
    this.forward = opts.forward ?? ((url, init) => fetch(url, init));
    this.serve = opts.serve ?? loopback;
  }

  /** Start listening; a second call keeps the first listener. */
  async listen(): Promise<void> {
    this.listening ??= await this.serve((request) => this.handle(request));
  }

  /** The proxy's URL; null until it listens. */
  get url(): string | null {
    return this.listening?.url ?? null;
  }

  close(): void {
    this.listening?.close();
    this.listening = null;
    this.grants.clear();
    this.bySession.clear();
    this.rejected.clear();
  }

  /** Whether an entry has a key in the store. */
  async hasKey(entryId: string): Promise<boolean> {
    return (await this.keys.get(entryId)) !== null;
  }

  /**
   * A new token for a session on an entry, replacing the session's earlier one. Throws while the proxy does not
   * listen: the session cannot reach its model then.
   */
  issue(sessionId: string, entryId: string, endpoint: ApiEndpoint): KeyGrant {
    const url = this.url;
    if (url === null) throw new Error("the heart's API key proxy is not running");
    this.revoke(sessionId);
    const token = `boros-${randomBytes(32).toString("hex")}`;
    const h = hash(token);
    this.grants.set(h, { sessionId, entryId, endpoint });
    this.bySession.set(sessionId, h);
    return { url, token };
  }

  /** The session's token stops working at once. */
  revoke(sessionId: string): void {
    const h = this.bySession.get(sessionId);
    if (h) this.grants.delete(h);
    this.bySession.delete(sessionId);
    this.rejected.delete(sessionId);
  }

  /** Whether the session's key was missing or refused by the provider since the last call; clears it. */
  takeRejected(sessionId: string): boolean {
    return this.rejected.delete(sessionId);
  }

  /** One request from a runtime: authenticate its token, swap in the key, forward to the entry's endpoint only. */
  async handle(request: Request): Promise<Response> {
    const found = this.tokenOf(request.headers);
    if (!found) return unauthorized("no session token");
    const grant = this.grants.get(hash(found.token));
    if (!grant) return unauthorized("unknown or revoked session token");
    const target = targetUrl(grant.endpoint.baseUrl, request.url);
    if (target === null) return new Response("boros key proxy: bad request path\n", { status: 400 });
    let key: string | null;
    try {
      key = await this.keys.get(grant.entryId);
    } catch (e) {
      this.rejected.add(grant.sessionId);
      return unauthorized(`the Keychain could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (key === null) {
      this.rejected.add(grant.sessionId);
      return unauthorized(`no API key for ${grant.entryId}: run \`boros key set ${grant.entryId}\``);
    }
    const headers = new Headers();
    request.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name) && !(KEY_HEADERS as readonly string[]).includes(name))
        headers.set(name, value);
    });
    headers.set(found.header, found.header === "authorization" ? `Bearer ${key}` : key);
    // Undici decodes compressed bodies but keeps their headers: ask for none, and drop them below if sent anyway.
    headers.set("accept-encoding", "identity");
    const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body !== null;
    let upstream: Response;
    try {
      upstream = await this.forward(target, {
        method: request.method,
        headers,
        redirect: "manual",
        ...(hasBody ? { body: request.body, duplex: "half" as const } : {}),
      });
    } catch (e) {
      return new Response(`boros key proxy: ${new URL(target).host} unreachable (${errorName(e)})\n`, {
        status: 502,
      });
    }
    if (upstream.status === 401 || upstream.status === 403) this.rejected.add(grant.sessionId);
    const back = new Headers();
    upstream.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name) && name !== "content-encoding") back.set(name, value);
    });
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: back,
    });
  }

  private tokenOf(headers: Headers): { header: (typeof KEY_HEADERS)[number]; token: string } | null {
    for (const header of KEY_HEADERS) {
      const raw = headers.get(header);
      if (!raw) continue;
      const token = header === "authorization" ? /^Bearer\s+(\S+)$/i.exec(raw.trim())?.[1] : raw.trim();
      if (token) return { header, token };
    }
    return null;
  }
}

/** The upstream URL of a request: the base URL with the request's path and query appended, on the base's host only. */
export function targetUrl(baseUrl: string, requestUrl: string): string | null {
  let incoming: URL;
  let base: URL;
  try {
    incoming = new URL(requestUrl, "http://127.0.0.1");
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (base.protocol !== "https:") return null;
  const path = incoming.pathname;
  if (!path.startsWith("/") || path.split("/").some((part) => part === "..")) return null;
  const target = new URL(`${base.origin}${base.pathname.replace(/\/$/, "")}${path}${incoming.search}`);
  return target.protocol === "https:" && target.host === base.host ? target.toString() : null;
}

/** An error's kind without its message, which may quote a request. */
function errorName(e: unknown): string {
  if (e instanceof Error) {
    const code = (e.cause as { code?: unknown } | undefined)?.code;
    return typeof code === "string" ? code : e.name;
  }
  return "error";
}
