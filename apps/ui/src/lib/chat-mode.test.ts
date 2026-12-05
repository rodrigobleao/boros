import { describe, expect, it } from "vitest";
import { chatModeOf, hasChatMode, otherMode, switchChatMode } from "./chat-mode";

describe("chat mode", () => {
  it("is manual for a head chat the user started", () => {
    expect(chatModeOf({})).toBe("manual");
    expect(chatModeOf(undefined)).toBe("manual");
  });

  it("reads the mode the heart reports", () => {
    expect(chatModeOf({ chatMode: "autonomous" })).toBe("autonomous");
  });

  it("is offered on a project's head chat only", () => {
    expect(hasChatMode({ kind: "head" })).toBe(true);
    expect(hasChatMode({ kind: "global" })).toBe(false);
    expect(hasChatMode({ kind: "fang" })).toBe(false);
  });

  it("switches to the other mode", () => {
    expect(otherMode("manual")).toBe("autonomous");
    expect(otherMode("autonomous")).toBe("manual");
  });

  it("asks the heart to switch the session's mode", async () => {
    const calls: unknown[] = [];
    const r = await switchChatMode("s1", "autonomous", async (...args) => {
      calls.push(args);
    });
    expect(r).toEqual({ kind: "switched", mode: "autonomous" });
    expect(calls).toEqual([["POST", "/api/sessions/s1/mode", { mode: "autonomous" }]]);
  });

  it("explains a refused switch", async () => {
    const r = await switchChatMode("s1", "manual", async () => {
      throw new Error("unknown session");
    });
    expect(r).toEqual({ kind: "failed", notice: "Mode not changed: unknown session" });
  });
});
