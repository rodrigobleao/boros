import { describe, expect, it, vi } from "vitest";
import { controlRequest, sendControl } from "./control";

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
