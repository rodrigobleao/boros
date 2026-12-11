import type { AttemptState, SessionInfo } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardAttempts } from "./cards";

function session(id: string, cardId: string | null, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    project: "app",
    kind: "fang",
    state: "running",
    title: id,
    cardId,
    runtime: "fake",
    tier: "standard",
    role: "fang",
    costUsd: 0,
    startedAt: "2026-12-11T10:00:00Z",
    endedAt: null,
    ...over,
  } as SessionInfo;
}

const states = (m: Record<string, AttemptState>) => (id: string) => m[id] ?? null;

describe("cardAttempts", () => {
  it("reports the attempt state of each card's live supervised session", () => {
    const out = cardAttempts(
      [session("s1", "APP-1"), session("s2", "APP-2", { kind: "chew" })],
      states({ s1: "running-tool", s2: "waiting-model" }),
    );
    expect(out).toEqual([
      { cardId: "APP-1", state: "running-tool", sessionId: "s1", kind: "fang" },
      { cardId: "APP-2", state: "waiting-model", sessionId: "s2", kind: "chew" },
    ]);
  });

  it("leaves out ended sessions, sessions of no card and sessions with no attempt", () => {
    const out = cardAttempts(
      [session("s1", "APP-1", { state: "ended" }), session("s2", null), session("s3", "APP-3")],
      states({ s1: "working", s2: "working" }),
    );
    expect(out).toEqual([]);
  });

  it("lets a busy reviewer speak for a card whose fang waits between turns", () => {
    const out = cardAttempts(
      [session("chew", "APP-1", { kind: "chew" }), session("fang", "APP-1")],
      states({ chew: "working", fang: "waiting-user" }),
    );
    expect(out).toEqual([{ cardId: "APP-1", state: "working", sessionId: "chew", kind: "chew" }]);
  });

  it("shows a stall over any other session of the same card", () => {
    const out = cardAttempts(
      [session("chew", "APP-1", { kind: "chew" }), session("fang", "APP-1")],
      states({ chew: "running-tool", fang: "stalled" }),
    );
    expect(out).toEqual([{ cardId: "APP-1", state: "stalled", sessionId: "fang", kind: "fang" }]);
  });

  it("takes the newest session when two are in states of the same rank", () => {
    const out = cardAttempts(
      [session("new", "APP-1"), session("old", "APP-1")],
      states({ new: "waiting-user", old: "waiting-user" }),
    );
    expect(out.map((a) => a.sessionId)).toEqual(["new"]);
  });
});
