import { describe, expect, it, vi } from "vitest";
import { controlRequest, HeartAnswerError, runControl, sendControl } from "./control";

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

  it("turns resume into the quota resume of a project", () => {
    expect(controlRequest(["resume", "boros"])).toEqual({
      path: "/api/cli/resume",
      body: { project: "boros" },
    });
    expect(controlRequest(["resume"])).toBeNull();
    expect(controlRequest(["resume", "boros", "extra"])).toBeNull();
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
