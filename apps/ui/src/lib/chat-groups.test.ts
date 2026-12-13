import type { ChatMessage } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { groupChat, groupTools, heartGroupLabel, toolGroupLabel } from "./chat-groups";
import type { TimelineItem } from "./chat-outbox";

const stored = (id: string, role: ChatMessage["role"]): TimelineItem => ({
  kind: "stored",
  message: { id, sessionId: "s", role, text: "x", at: "2026-01-01T00:00:00.000Z" },
});
const shape = (items: TimelineItem[]) =>
  groupTools(items).map((row) => (row.kind === "tools" ? row.calls.map((c) => c.id) : row.kind));

describe("grouping tool calls", () => {
  it("puts consecutive tool calls in one group", () => {
    expect(shape([stored("a", "tool"), stored("b", "tool"), stored("c", "tool")])).toEqual([["a", "b", "c"]]);
  });

  it("groups a single tool call between messages", () => {
    expect(shape([stored("u", "user"), stored("a", "tool"), stored("r", "assistant")])).toEqual([
      "message",
      ["a"],
      "message",
    ]);
  });

  it("starts a new group after a message", () => {
    expect(shape([stored("a", "tool"), stored("r", "assistant"), stored("b", "tool")])).toEqual([
      ["a"],
      "message",
      ["b"],
    ]);
  });

  it("keeps a group's key while calls are added to it", () => {
    const [one] = groupTools([stored("a", "tool")]);
    const [two] = groupTools([stored("a", "tool"), stored("b", "tool")]);
    expect(two?.key).toBe(one?.key);
  });

  it("says how many tools were used", () => {
    expect(toolGroupLabel(1)).toBe("1 tool call");
    expect(toolGroupLabel(3)).toBe("3 tool calls");
  });
});

describe("heart lines in a head chat", () => {
  const heartShape = (items: TimelineItem[]) =>
    groupChat(items).map((row) => (row.kind === "heart" ? row.lines.map((l) => l.id) : row.kind));

  it("collapses consecutive heart lines into one row", () => {
    expect(heartShape([stored("a", "system"), stored("b", "system"), stored("c", "system")])).toEqual([
      ["a", "b", "c"],
    ]);
  });

  it("keeps messages as messages and starts a new row after one", () => {
    expect(
      heartShape([
        stored("u", "user"),
        stored("a", "system"),
        stored("r", "assistant"),
        stored("b", "system"),
      ]),
    ).toEqual(["message", ["a"], "message", ["b"]]);
  });

  it("keeps the row's key while lines are added", () => {
    const [one] = groupChat([stored("a", "system")]);
    const [two] = groupChat([stored("a", "system"), stored("b", "system")]);
    expect(two?.key).toBe(one?.key);
  });

  it("says how many lines went to Activity", () => {
    expect(heartGroupLabel(1)).toBe("1 heart line, in Activity");
    expect(heartGroupLabel(4)).toBe("4 heart lines, in Activity");
  });
});
