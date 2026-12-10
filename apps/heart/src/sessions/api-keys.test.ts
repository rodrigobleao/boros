import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { AgentSession, StartOptions } from "../runtimes/types";
import { MemoryKeyStore } from "../secrets/keys";
import { type Forward, isSessionToken, KeyProxy } from "../secrets/proxy";
import { SettingsStore } from "../settings/store";
import { SessionManager } from "./manager";

const brain = join(import.meta.dirname, "../../../../brain");
const KEY = "sk-known-fake-key-5f1e2d3c4b5a69788796a5b4";
const endpoint = {
  baseUrl: "https://api.example.com",
  urlEnv: "REMOTE_BASE_URL",
  tokenEnv: "REMOTE_API_KEY",
};
const caps = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: true,
  resume: true,
};

/** A runtime that calls its model through the URL and token it was given before each turn, as a real one would. */
class ProxyCallingAdapter extends FakeAdapter {
  constructor(
    private readonly proxy: KeyProxy,
    script: FakeScript = {},
  ) {
    super(script);
  }

  override start(opts: StartOptions): AgentSession {
    const inner = super.start(opts);
    let chain = Promise.resolve();
    return {
      ...inner,
      send: (text) => {
        chain = chain.then(async () => {
          const url = opts.sandbox.env[endpoint.urlEnv];
          const token = opts.sandbox.env[endpoint.tokenEnv];
          if (url && token) {
            const res = await this.proxy.handle(
              new Request(`${url}/v1/messages`, {
                method: "POST",
                headers: { "x-api-key": token, "content-type": "application/json" },
                body: JSON.stringify({ prompt: text }),
              }),
            );
            await res.text();
          }
          inner.send(text);
        });
      },
    };
  }
}

function manager(opts: { keys?: Record<string, string>; upstreamStatus?: number } = {}) {
  const home = tempDir("api-keys");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  const legacy = { roles: ["fang" as const, "chew" as const], riskCeiling: "high" as const };
  settings.update({
    runtimes: { fake: { enabled: true }, codex: { enabled: true } },
    ais: [
      {
        id: "remote-a",
        runtime: "fake",
        model: "remote-model",
        family: "remotes",
        authKind: "apiKey",
        capabilities: caps,
        endpoint,
        ...legacy,
      },
      {
        id: "local-b",
        runtime: "codex",
        model: "local-model",
        family: "locals",
        authKind: "local",
        capabilities: caps,
        ...legacy,
      },
      ...settings.get().ais,
    ],
    routing: { cooldownMinutes: 10 },
  });
  const upstream: Array<{ url: string; headers: Headers }> = [];
  const forward: Forward = async (url, init) => {
    upstream.push({ url, headers: new Headers(init.headers) });
    return new Response("{}", { status: opts.upstreamStatus ?? 200 });
  };
  const proxy = new KeyProxy({
    keys: new MemoryKeyStore(opts.keys ?? { "remote-a": KEY }),
    forward,
    serve: async () => ({ url: "http://127.0.0.1:7999", close: () => {} }),
  });
  const fake = new ProxyCallingAdapter(proxy);
  const codex = new FakeAdapter({ respond: () => "done locally" });
  const warnings: string[] = [];
  const db = new Db(":memory:");
  const sessions = new SessionManager({
    db,
    hub: new Hub(),
    settings,
    adapters: { fake, codex },
    transcriptsDir: join(home, "transcripts"),
    usage: { onRateLimit: () => {} },
    isolated: () => true,
    brainVersion: "1.0.0",
    tempRoot: join(home, "tmp"),
    warn: (m) => warnings.push(m),
    problem: (e) => warnings.push(e.message),
    apiKeys: proxy,
  });
  const start = () =>
    sessions.start({
      project: "app",
      kind: "fang",
      role: "fang",
      risk: "high",
      title: "fang",
      cardId: "APP-1",
      cwd: home,
      level: "executor",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
  return { sessions, proxy, fake, codex, start, upstream, warnings, db, home };
}

/** Every file's text under a folder. */
function filesText(dir: string): string {
  let text = "";
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    text += statSync(path).isDirectory() ? filesText(path) : readFileSync(path, "utf8");
  }
  return text;
}

describe("sessions on an API key AI (HEART-57)", () => {
  it("gives the runtime only the proxy URL and a token of its own", async () => {
    const { sessions, proxy, fake, start } = await listening(manager());
    const s = start();
    const env = fake.sessions[0]?.sandbox.env ?? {};
    expect(env[endpoint.urlEnv]).toBe(proxy.url);
    expect(isSessionToken(env[endpoint.tokenEnv] ?? "")).toBe(true);
    expect(JSON.stringify(fake.sessions)).not.toContain(KEY);
    sessions.end(s.id);
  });

  it("revokes the session's token when the session ends", async () => {
    const { sessions, proxy, fake, start, upstream } = await listening(manager());
    const s = start();
    await sessions.send(s.id, "work", "heart");
    expect(upstream).toHaveLength(1);
    const token = fake.sessions[0]?.sandbox.env[endpoint.tokenEnv] ?? "";
    sessions.end(s.id);
    const res = await proxy.handle(
      new Request("http://127.0.0.1:7999/v1/messages", { headers: { "x-api-key": token } }),
    );
    expect(res.status).toBe(401);
    expect(upstream).toHaveLength(1);
  });

  it("fails a turn whose key is missing for availability (auth), and routing moves to the next AI", async () => {
    const { sessions, fake, codex, start } = await listening(manager({ keys: {} }));
    const s = start();
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn).toMatchObject({ isError: true, unavailable: { cause: "auth", resetsAt: null } });
    expect(fake.messages).toEqual([]);
    expect(sessions.messages(s.id).map((m) => m.text)).toContain(
      "error: no API key for remote-a in the Keychain: run `boros key set remote-a`",
    );
    const switched = sessions.failOver(s.id, { cause: "auth", resetsAt: null });
    expect(switched).toMatchObject({ from: { ai: "remote-a" }, to: { ai: "local-b" } });
    expect(await sessions.send(s.id, "work", "heart")).toMatchObject({
      isError: false,
      text: "done locally",
    });
    expect(codex.sessions[0]?.sandbox.env[endpoint.tokenEnv]).toBeUndefined();
    sessions.end(s.id);
  });

  it("fails a turn whose key the provider refuses for availability (auth)", async () => {
    const { sessions, start } = await listening(manager({ upstreamStatus: 401 }));
    const s = start();
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn).toMatchObject({ isError: true, unavailable: { cause: "auth", resetsAt: null } });
    sessions.end(s.id);
  });

  it("fails over when the proxy does not run", async () => {
    const m = manager();
    const s = m.start();
    const turn = await m.sessions.send(s.id, "work", "heart");
    expect(turn.unavailable).toEqual({ cause: "auth", resetsAt: null });
    expect(m.fake.sessions[0]?.sandbox.env[endpoint.tokenEnv]).toBeUndefined();
    m.sessions.end(s.id);
  });

  it("writes a known key into no environment, transcript, database row or log", async () => {
    const { sessions, fake, start, upstream, warnings, db, home } = await listening(manager());
    const s = start();
    await sessions.send(s.id, "first", "heart");
    await sessions.send(s.id, "second", "user");
    sessions.end(s.id);
    // The provider did get the key: the check below is not vacuous.
    expect(upstream.map((u) => u.headers.get("x-api-key"))).toEqual([KEY, KEY]);
    expect(JSON.stringify(fake.sessions)).not.toContain(KEY);
    expect(Object.values(process.env).join("\n")).not.toContain(KEY);
    expect(filesText(home)).not.toContain(KEY);
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    for (const { name } of tables)
      expect(JSON.stringify(db.all(`SELECT * FROM "${name}"`))).not.toContain(KEY);
    expect(warnings.join("\n")).not.toContain(KEY);
  });
});

async function listening<T extends { proxy: KeyProxy }>(m: T): Promise<T> {
  await m.proxy.listen();
  return m;
}

describe("API key AIs in the settings", () => {
  const entry = {
    id: "remote-a",
    runtime: "acp",
    model: "m",
    family: "f",
    authKind: "apiKey",
    capabilities: caps,
  };
  const ais = SettingsSchema.shape.ais;

  it("accepts an apiKey AI with an HTTPS endpoint", () => {
    expect(ais.safeParse([{ ...entry, endpoint }]).success).toBe(true);
  });

  it("refuses an apiKey AI without an endpoint", () => {
    expect(ais.safeParse([entry]).success).toBe(false);
  });

  it("refuses an endpoint that is not HTTPS or carries credentials", () => {
    for (const baseUrl of ["http://api.example.com", "https://user:pw@api.example.com", "https://a.com/?k=1"])
      expect(ais.safeParse([{ ...entry, endpoint: { ...endpoint, baseUrl } }]).success).toBe(false);
  });
});
