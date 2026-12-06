import type { SessionInfo } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  cardChatLinks,
  chatTitle,
  historyChats,
  pendingFor,
  pendingTotal,
  sidebarChats,
  UnreadTracker,
} from "./chats";
import type { PendingAction } from "./hooks";

function session(
  id: string,
  chat: NonNullable<SessionInfo["chat"]> | undefined,
  startedAt: string,
): SessionInfo {
  return {
    id,
    project: "app",
    kind: "head",
    state: "waiting_user",
    title: id,
    cardId: null,
    runtime: "claude",
    tier: "reasoning",
    role: "head",
    costUsd: 0,
    startedAt,
    endedAt: null,
    chat,
  };
}
const open = (kind: "boros" | "card" | "free") => ({
  kind,
  cardId: kind === "card" ? "APP-1" : null,
  titleSource: "default" as const,
  archivedAt: null,
});
const pending = (id: string, sessionId: string | null): PendingAction => ({
  id,
  project: "app",
  sessionId,
  confirm: "tap",
  summary: id,
  action: { action: "x" },
});

describe("the sidebar's chats", () => {
  it("pins the current Boros Head and lists every other open chat, oldest first", () => {
    const old = session("old-boros", { ...open("boros"), archivedAt: "2026-01-02" }, "2026-01-01");
    const list = [
      session("free", open("free"), "2026-01-04"),
      session("boros", open("boros"), "2026-01-03"),
      session("card", open("card"), "2026-01-03T01:00"),
      old,
    ];
    const { boros, open: chats } = sidebarChats(list);
    expect(boros?.id).toBe("boros");
    expect(chats.map((c) => c.id)).toEqual(["card", "free"]);
  });

  it("has no limit on open chats", () => {
    const many = Array.from({ length: 40 }, (_, i) => session(`c${i}`, open("free"), `2026-01-01T00:${i}`));
    expect(sidebarChats(many).open).toHaveLength(40);
  });

  it("leaves archived chats to History, newest first", () => {
    const a = session("a", { ...open("free"), archivedAt: "2026-02-01" }, "2026-01-01");
    const b = session("b", { ...open("card"), archivedAt: "2026-03-01" }, "2026-01-02");
    expect(historyChats([a, b, session("c", open("free"), "2026-01-03")]).map((s) => s.id)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("what waits in a chat", () => {
  const boros = session("boros", open("boros"), "1");
  const free = session("free", open("free"), "2");
  const all = [pending("mine", "free"), pending("other", "boros"), pending("old", null)];

  it("shows an item only in the chat that raised it", () => {
    expect(pendingFor(all, free).map((a) => a.id)).toEqual(["mine"]);
  });

  it("shows an item with no recorded chat in the Boros Head", () => {
    expect(pendingFor(all, boros).map((a) => a.id)).toEqual(["other", "old"]);
  });

  it("shows a fang's request in the fang's chat", () => {
    const fang = { ...session("fang-1", undefined, "3"), kind: "fang" as const };
    expect(pendingFor([pending("write", "fang-1")], fang).map((a) => a.id)).toEqual(["write"]);
  });

  it("counts every item across chats in the header", () => {
    expect(pendingTotal(["app/APP-1"], all)).toBe(4);
  });
});

describe("unread chats", () => {
  it("marks a chat that got a message while another was open, and clears it when opened", () => {
    const t = new UnreadTracker();
    t.open("a");
    t.onMessage("b", "assistant");
    t.onMessage("a", "assistant");
    expect(t.has("b")).toBe(true);
    expect(t.has("a")).toBe(false);
    t.open("b");
    expect(t.count()).toBe(0);
  });

  it("ignores the user's own messages and tells listeners once per change", () => {
    const t = new UnreadTracker();
    let calls = 0;
    t.subscribe(() => calls++);
    t.onMessage("b", "user");
    t.onMessage("b", "system");
    t.onMessage("b", "assistant");
    expect(calls).toBe(1);
  });
});

describe("card chat links", () => {
  it("links the interview chat, the fang and the review that exist", () => {
    expect(cardChatLinks({ chat: "c", fang: "f", review: null })).toEqual([
      { label: "Interview chat", session: "c", to: "/p/$project/chat/$session" },
      { label: "Fang", session: "f", to: "/p/$project/fang/$session" },
    ]);
    expect(cardChatLinks({ chat: null, fang: null, review: null })).toEqual([]);
  });
});

describe("chat titles", () => {
  it("names the project's Boros Head, and every other chat by its own title", () => {
    expect(chatTitle(session("x", open("boros"), "1"))).toBe("Boros Head");
    expect(chatTitle({ ...session("x", open("free"), "1"), title: "Pricing" })).toBe("Pricing");
  });
});
