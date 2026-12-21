import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import {
  CONTROL_USAGE,
  controlRequest,
  HeartAnswerError,
  noTokenMessage,
  readHeartRuns,
  runControl,
  SAY_STORED,
  sendControl,
} from "./control";
import { homeProblem } from "./doctor";
import { heartPlist } from "./install";

describe("boros control commands", () => {
  it("turns eat, bite, bask and status into heart commands", () => {
    expect(controlRequest(["eat", "boros"])).toEqual({
      path: "/api/cli/command",
      body: { project: "boros", command: "eat" },
    });
    expect(controlRequest(["bite", "boros", "FIX-3"])).toEqual({
      path: "/api/cli/command",
      body: { project: "boros", command: "bite", arg: "FIX-3" },
    });
    expect(controlRequest(["status", "boros"])).toEqual({
      path: "/api/cli/command",
      body: { project: "boros", command: "rattle" },
    });
  });

  it("sends a card named by #<number>, repo#<number> or an old id as written, and a bare number as #<number>", () => {
    expect(controlRequest(["retry", "boros", "#12"])?.body).toEqual({ project: "boros", card: "#12" });
    expect(controlRequest(["retry", "boros", "12"])?.body).toEqual({ project: "boros", card: "#12" });
    expect(controlRequest(["reply", "boros", "web#12", "go"])?.body).toEqual({
      project: "boros",
      card: "web#12",
      text: "go",
    });
    expect(controlRequest(["model", "boros", "WEB-3", "default"])?.body).toEqual({
      project: "boros",
      card: "WEB-3",
      model: null,
    });
    expect(controlRequest(["bite", "boros", "12"])?.body).toEqual({
      project: "boros",
      command: "bite",
      arg: "#12",
    });
    expect(controlRequest(["decisions", "boros", "12"])?.body).toEqual({ project: "boros", card: "#12" });
  });

  it("turns kill and revive into the global or a project's kill switch", () => {
    expect(controlRequest(["kill"])).toEqual({ path: "/api/cli/kill", body: {} });
    expect(controlRequest(["kill", "boros"])).toEqual({ path: "/api/cli/kill", body: { project: "boros" } });
    expect(controlRequest(["revive"])).toEqual({ path: "/api/cli/revive", body: {} });
    expect(controlRequest(["revive", "boros"])).toEqual({
      path: "/api/cli/revive",
      body: { project: "boros" },
    });
    expect(controlRequest(["kill", "boros", "extra"])).toBeNull();
  });

  it("turns breaker close into closing a project's circuit breaker", () => {
    expect(controlRequest(["breaker", "close", "boros"])).toEqual({
      path: "/api/cli/breaker/close",
      body: { project: "boros" },
    });
    expect(controlRequest(["breaker", "close"])).toBeNull();
    expect(controlRequest(["breaker", "open", "boros"])).toBeNull();
    expect(controlRequest(["breaker", "close", "boros", "extra"])).toBeNull();
  });

  it("turns resume into the quota resume of a project", () => {
    expect(controlRequest(["resume", "boros"])).toEqual({
      path: "/api/cli/resume",
      body: { project: "boros" },
    });
    expect(controlRequest(["resume"])).toBeNull();
    expect(controlRequest(["resume", "boros", "extra"])).toBeNull();
  });

  it("turns self-consumption on or off, with an optional reason, into the heart's switch", () => {
    expect(controlRequest(["self-consumption", "off", "watching", "the", "quota"])).toEqual({
      path: "/api/cli/self-consumption",
      body: { mode: "off", reason: "watching the quota" },
    });
    expect(controlRequest(["self-consumption", "on"])).toEqual({
      path: "/api/cli/self-consumption",
      body: { mode: "on" },
    });
    expect(controlRequest(["self-consumption"])).toBeNull();
    expect(controlRequest(["self-consumption", "sometimes"])).toBeNull();
  });

  it("turns lick-all and lick-stop into the lick command of a project", () => {
    expect(controlRequest(["lick-all", "boros"])).toEqual({
      path: "/api/cli/command",
      body: { project: "boros", command: "lick", arg: "all" },
    });
    expect(controlRequest(["lick-all", "boros", "--long-term"])).toEqual({
      path: "/api/cli/command",
      body: { project: "boros", command: "lick", arg: "all long-term" },
    });
    expect(controlRequest(["lick-stop", "boros"])).toEqual({
      path: "/api/cli/command",
      body: { project: "boros", command: "lick", arg: "stop" },
    });
    expect(controlRequest(["lick-all", "boros", "--other"])).toBeNull();
    expect(controlRequest(["lick-all"])).toBeNull();
  });

  it("joins the words of a message", () => {
    expect(controlRequest(["say", "boros", "create", "the", "ADR"])).toEqual({
      path: "/api/cli/say",
      body: { project: "boros", text: "create the ADR" },
    });
    expect(controlRequest(["say", "global", "hello"])).toEqual({
      path: "/api/cli/say",
      body: { project: null, text: "hello" },
    });
    expect(controlRequest(["reply", "boros", "FIX-3", "continue"])).toEqual({
      path: "/api/cli/reply",
      body: { project: "boros", card: "FIX-3", text: "continue" },
    });
    expect(controlRequest(["retry", "boros", "FIX-3"])).toEqual({
      path: "/api/cli/retry",
      body: { project: "boros", card: "FIX-3" },
    });
  });

  it("pins a card's model, with an optional effort, or removes the pin", () => {
    expect(controlRequest(["model", "boros", "UI-1", "claude/claude-opus-5-5:high"])).toEqual({
      path: "/api/cli/model",
      body: {
        project: "boros",
        card: "UI-1",
        model: { runtime: "claude", model: "claude-opus-5-5", effort: "high" },
      },
    });
    expect(controlRequest(["model", "boros", "UI-1", "codex/gpt-x"])).toEqual({
      path: "/api/cli/model",
      body: { project: "boros", card: "UI-1", model: { runtime: "codex", model: "gpt-x" } },
    });
    expect(controlRequest(["model", "boros", "UI-1", "default"])).toEqual({
      path: "/api/cli/model",
      body: { project: "boros", card: "UI-1", model: null },
    });
    expect(controlRequest(["model", "boros", "UI-1", "nonsense"])).toBeNull();
    expect(controlRequest(["model", "boros", "UI-1"])).toBeNull();
  });

  it("reads a project's digest and acts on its items", () => {
    expect(controlRequest(["digest", "app"])).toEqual({ path: "/api/cli/digest", body: { project: "app" } });
    expect(controlRequest(["digest", "app", "accept", "#3"])).toEqual({
      path: "/api/cli/digest/act",
      body: { project: "app", item: 3, verb: "accept" },
    });
    expect(controlRequest(["digest", "app", "swap", "3", "use", "postgres"])).toEqual({
      path: "/api/cli/digest/act",
      body: { project: "app", item: 3, verb: "swap", option: "use postgres" },
    });
    expect(controlRequest(["digest", "app", "undo", "4"])).toEqual({
      path: "/api/cli/digest/act",
      body: { project: "app", item: 4, verb: "undo" },
    });
    expect(controlRequest(["digest", "app", "ack", "1", "#2"])).toEqual({
      path: "/api/cli/digest/ack",
      body: { project: "app", items: [1, 2] },
    });
    expect(controlRequest(["digest", "app", "ack", "all"])).toEqual({
      path: "/api/cli/digest/ack",
      body: { project: "app", items: "all" },
    });
    expect(controlRequest(["digest", "app", "undo"])).toBeNull();
    expect(controlRequest(["digest", "app", "ack", "x"])).toBeNull();
  });

  it("lists, accepts and swaps decisions", () => {
    expect(controlRequest(["decisions", "boros"])).toEqual({
      path: "/api/cli/decisions",
      body: { project: "boros" },
    });
    expect(controlRequest(["decisions", "boros", "HEART-34"])).toEqual({
      path: "/api/cli/decisions",
      body: { project: "boros", card: "HEART-34" },
    });
    expect(controlRequest(["decisions", "accept", "D-3"])).toEqual({
      path: "/api/cli/decisions/accept",
      body: { id: "D-3" },
    });
    expect(controlRequest(["decisions", "swap", "D-3"])).toEqual({
      path: "/api/cli/decisions/swap",
      body: { id: "D-3" },
    });
    expect(controlRequest(["decisions", "swap", "D-3", "use", "fetch"])).toEqual({
      path: "/api/cli/decisions/swap",
      body: { id: "D-3", option: "use fetch" },
    });
  });

  it("is null for anything incomplete or unknown", () => {
    expect(controlRequest(["eat"])).toBeNull();
    expect(controlRequest(["say", "boros"])).toBeNull();
    expect(controlRequest(["reply", "boros", "FIX-3"])).toBeNull();
    expect(controlRequest(["shed", "boros"])).toBeNull();
  });

  it("sends the token to the local heart and returns its reply", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ reply: "Eating boros" }), { status: 200 }));
    const out = await sendControl({ token: "t", port: 7414, fetch }, { path: "/api/cli/command", body: {} });
    expect(out).toBe("Eating boros");
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:7414/api/cli/command", {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: "{}",
    });
  });

  it.each([
    [
      "started",
      {
        outcome: "started",
        card: "FIX-3",
        text: "Next: FIX-3 A fix (fix, v0.2).",
        startsWhen: null,
        startsAt: null,
      },
      "Next: FIX-3 A fix (fix, v0.2).",
    ],
    [
      "refused",
      {
        outcome: "refused",
        card: "FIX-3",
        text: "FIX-3 is done, not ready.",
        startsWhen: null,
        startsAt: null,
      },
      "Refused: FIX-3 is done, not ready.",
    ],
    [
      "deferred",
      {
        outcome: "deferred",
        card: "FIX-3",
        text: "FIX-3 waits: boros is updating.",
        startsWhen: "after the update restart",
        startsAt: "2026-12-11T10:00:00.000Z",
      },
      "Deferred: FIX-3 waits: boros is updating.\nFIX-3 waits in the start queue and starts by itself after the update restart (expected by 2026-12-11T10:00:00.000Z).",
    ],
  ])("prints a %s bite with what it did", async (_outcome, bite, printed) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ reply: bite.text, bite })));
    const out = await sendControl(
      { token: "t", port: 7414, fetch },
      { path: "/api/cli/command", body: { project: "boros", command: "bite", arg: "FIX-3" } },
    );
    expect(out).toBe(printed);
  });

  it("fails with the heart's error", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "no such card" }), { status: 404 }));
    await expect(
      sendControl({ token: "t", port: 7414, fetch }, { path: "/api/cli/reply", body: {} }),
    ).rejects.toThrow("no such card");
  });
});

describe("runControl", () => {
  const status = {
    volume: "/Volumes/borosEnv",
    path: "/Volumes/borosEnv/boros-home",
    since: "2026-12-09T10:00:00.000Z",
  };
  const now = () => new Date("2026-12-09T10:30:00Z");
  const refused = async (): Promise<string> => {
    throw new TypeError("fetch failed");
  };

  it("prints the heart's reply", async () => {
    expect(await runControl("status", { send: async () => "3 cards", waiting: () => status })).toEqual({
      ok: true,
      text: "3 cards",
    });
  });

  it("says boros waits for its volume, with its path and since when, when the heart does not answer", async () => {
    const r = await runControl("status", { send: refused, waiting: () => status, now });
    expect(r.ok).toBe(true);
    expect(r.text).toContain("waiting for the volume /Volumes/borosEnv");
    expect(r.text).toContain("/Volumes/borosEnv/boros-home");
    expect(r.text).toContain("since 2026-12-09T10:00:00.000Z (30 min ago)");
  });

  it("reports the connection error when boros is not waiting for a volume", async () => {
    expect(await runControl("status", { send: refused, waiting: () => null })).toEqual({
      ok: false,
      text: "fetch failed",
    });
  });

  it("fails other commands with the wait", async () => {
    const r = await runControl("eat", { send: refused, waiting: () => status, now });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("waiting for the volume");
  });

  it("reports an error the heart answered with as it is", async () => {
    const r = await runControl("status", {
      send: async () => {
        throw new HeartAnswerError("unknown project");
      },
      waiting: () => status,
    });
    expect(r).toEqual({ ok: false, text: "unknown project" });
  });
});

describe("say, reply and retry while the heart restarts", () => {
  const refusedError = () =>
    new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });

  /** A clock that only moves when the command sleeps, and a send that fails `downFor` times before it answers. */
  function restarting(downFor: number, error: () => unknown = refusedError) {
    let at = 0;
    const sent = { count: 0 };
    return {
      sent,
      deps: {
        waiting: () => null,
        progress: () => {},
        now: () => new Date(at),
        sleep: async (ms: number) => {
          at += ms;
        },
        logs: () => "/Users/me/Library/Logs/boros-heart.log and /Users/me/Library/Logs/boros-heart.err.log",
        send: async () => {
          sent.count++;
          if (sent.count <= downFor) throw error();
          return "the head's answer";
        },
      },
    };
  }

  it.each(["say", "reply", "retry"])(
    "%s waits for a heart that refuses connections, then prints its answer",
    async (command) => {
      const r = restarting(5);
      const progress = vi.fn();
      expect(await runControl(command, { ...r.deps, progress })).toEqual({
        ok: true,
        text: "the head's answer",
      });
      expect(r.sent.count).toBe(6);
      expect(progress).toHaveBeenCalledTimes(1);
    },
  );

  it("waits for a heart that answers 503 while it updates", async () => {
    const fetch = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ reply: "done" }));
    const r = restarting(0);
    const out = await runControl("say", {
      ...r.deps,
      send: () => sendControl({ token: "t", port: 1, fetch }, { path: "/api/cli/say", body: {} }),
    });
    expect(out).toEqual({ ok: true, text: "done" });
  });

  it("say, reply and retry fail with a clear message and the heart's logs when it never comes back", async () => {
    for (const command of ["say", "reply", "retry"]) {
      const r = restarting(Number.POSITIVE_INFINITY);
      const out = await runControl(command, { ...r.deps, restartWaitMs: 60_000 });
      expect(out.ok).toBe(false);
      expect(out.text).toContain("the heart did not answer for 60 s");
      expect(out.text).toContain("fetch failed");
      expect(out.text).toContain("/Users/me/Library/Logs/boros-heart.err.log");
      expect(r.sent.count).toBe(31);
    }
  });

  it("tells on stderr that it waits for the heart when no progress is given", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const { progress: _quiet, ...deps } = restarting(2).deps;
      expect(await runControl("say", deps)).toEqual({ ok: true, text: "the head's answer" });
      expect(write).toHaveBeenCalledTimes(1);
      expect(String(write.mock.calls[0]?.[0])).toContain("the heart is not answering (restarting?)");
    } finally {
      write.mockRestore();
    }
  });

  it("never sends again a request cut off after it was sent", async () => {
    const reset = () =>
      new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
    const r = restarting(1, reset);
    expect(await runControl("retry", r.deps)).toEqual({ ok: false, text: "fetch failed" });
    expect(r.sent.count).toBe(1);
  });

  it("does not wait on other commands", async () => {
    const r = restarting(1);
    expect(await runControl("eat", r.deps)).toEqual({ ok: false, text: "fetch failed" });
    expect(r.sent.count).toBe(1);
  });

  it("fails say instead of printing an empty answer, saying where the stored answer will appear", async () => {
    const fetch = vi.fn(async () => Response.json({ reply: "" }));
    const out = await runControl("say", {
      waiting: () => null,
      send: () => sendControl({ token: "t", port: 1, fetch }, { path: "/api/cli/say", body: {} }),
    });
    expect(out.ok).toBe(false);
    expect(out.text).toBe(SAY_STORED);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("says the message is stored and where its answer will appear when the heart restarts mid-answer", async () => {
    // The connection the heart held for the answer is cut when it restarts: fetch rejects with "fetch failed".
    for (const cut of [
      () =>
        new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }),
      () =>
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }),
        }),
    ]) {
      const r = restarting(1, cut);
      const out = await runControl("say", r.deps);
      expect(out).toEqual({ ok: true, text: SAY_STORED });
      expect(out.text).not.toContain("fetch failed");
      expect(out.text).toContain("your message is stored");
      expect(out.text).toContain("Boros Head chat");
      // Never sent again: the heart already has it.
      expect(r.sent.count).toBe(1);
    }
  });

  it("reports a say that failed before its request reached the heart, never as stored", async () => {
    const before = [
      // No CLI token (cli/index.ts deps()).
      new Error("no CLI token at /home/.boros/cli-token: start the heart once (it creates it)"),
      // Settings that cannot be read.
      new Error("settings.yaml: web.port: Expected number, received string"),
      // A fetch that failed without a connection cut after sending.
      new TypeError("fetch failed"),
      new TypeError("fetch failed", { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) }),
    ];
    for (const error of before) {
      const r = restarting(1, () => error);
      const out = await runControl("say", r.deps);
      expect(out).toEqual({ ok: false, text: error.message });
      expect(r.sent.count).toBe(1);
    }
  });

  it("prints the head's answer when the heart comes back before answering", async () => {
    const r = restarting(3);
    expect(await runControl("say", r.deps)).toEqual({ ok: true, text: "the head's answer" });
  });
});

describe("a BOROS_HOME the installed heart does not use", () => {
  function installed() {
    const root = tempDir("control");
    const home = join(root, "home");
    const other = join(root, "other");
    mkdirSync(home);
    mkdirSync(other);
    const plist = join(root, "heart.plist");
    const xml = heartPlist({ program: ["tsx"], repo: root, homeId: "id", logs: root, env: {} });
    // An older plist names the data folder itself.
    writeFileSync(
      plist,
      xml.replace("<key>BOROS_HOME_ID</key>", `<key>BOROS_HOME</key><string>${home}</string>$&`),
    );
    return { root, home, other, plist };
  }

  it.each(["eat", "bite", "bask", "status", "say", "retry", "release"])(
    "stops %s before anything is sent and names the heart's folder",
    async (command) => {
      const w = installed();
      for (const env of [w.other, join(w.root, "absent")]) {
        const send = vi.fn(async () => "ok");
        const outcome = await runControl(command, {
          homeProblem: () =>
            homeProblem({ BOROS_HOME: env, BOROS_CONFIG: join(w.root, "config.yaml") }, w.plist),
          send,
          waiting: () => null,
        });
        expect(outcome).toEqual({ ok: false, text: expect.stringContaining(w.home) });
        expect(outcome.text).toContain(`BOROS_HOME=${env}`);
        expect(outcome.text).not.toContain("start the heart once");
        expect(send).not.toHaveBeenCalled();
      }
    },
  );
});

describe("the missing CLI token", () => {
  it.each([
    ["env", "BOROS_HOME in the environment"],
    ["config", "dataDir in /c.yaml"],
    ["plist", "BOROS_HOME in /h.plist"],
    ["default", "the default data folder"],
  ] as const)("says its path came from %s", (source, words) => {
    const text = noTokenMessage("/d/cli-token", { source, config: "/c.yaml", plist: "/h.plist" });
    expect(text).toContain("no CLI token at /d/cli-token");
    expect(text).toContain(words);
  });
});

describe("readHeartRuns", () => {
  const body = { contract: 1, heart: { version: "0.1.0", commit: "abc" }, checkout: "/r" };

  it("asks the heart's health endpoint with the CLI token", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(body));
    expect(await readHeartRuns({ token: "t", port: 7414, fetch })).toEqual({
      heart: body.heart,
      checkout: "/r",
    });
    expect(fetch.mock.calls[0]?.[0]).toBe("http://127.0.0.1:7414/api/health");
    expect(fetch.mock.calls[0]?.[1].headers).toEqual({ authorization: "Bearer t" });
  });

  it("rejects an answer that is not a health report", async () => {
    const refuse = async () => Response.json({ error: "unauthenticated" }, { status: 401 });
    await expect(readHeartRuns({ token: "t", port: 1, fetch: refuse })).rejects.toThrow("401");
    const junk = async () => Response.json({ hello: "world" });
    await expect(readHeartRuns({ token: "t", port: 1, fetch: junk })).rejects.toThrow();
  });
});

describe("CONTROL_USAGE", () => {
  it("lists boros inspect", () => {
    expect(CONTROL_USAGE).toContain("boros inspect");
  });
});

describe("boros analyze", () => {
  it("starts an analysis of a type and prints the heart's reply with the last measured cost", async () => {
    expect(controlRequest(["analyze", "boros", "backlog"])).toEqual({
      path: "/api/cli/analyze",
      body: { project: "boros", type: "backlog" },
    });
    expect(controlRequest(["analyze", "boros"])).toBeNull();
    const reply = "The backlog analysis runs. The last backlog analysis cost $0.50 (1200 tokens).";
    const fetch = vi.fn(async () => new Response(JSON.stringify({ reply }), { status: 200 }));
    const request = controlRequest(["analyze", "boros", "backlog"]);
    if (!request) throw new Error("no request");
    expect(await sendControl({ token: "t", port: 1, fetch }, request)).toBe(reply);
  });
});
