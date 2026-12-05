import type { ChatMessage } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { TimelineItem } from "./chat-outbox";
import { awaitingReply, toolLine } from "./chat-view";

const stored = (role: ChatMessage["role"], value = "x"): TimelineItem => ({
  kind: "stored",
  message: { id: `${role}-${value}`, sessionId: "s", role, text: value, at: "2026-01-01T00:00:00.000Z" },
});
const local = (status: "sending" | "failed"): TimelineItem => ({
  kind: "local",
  entry: {
    key: "k",
    sessionId: "s",
    text: "x",
    sentAt: 0,
    known: [],
    state: status === "failed" ? { status, error: "offline" } : { status },
  },
});

describe("the reply being awaited", () => {
  it("is awaited while a running session has not answered the user's last message", () => {
    expect(awaitingReply("running", [stored("assistant"), stored("user"), stored("tool")])).toBe(true);
  });

  it("is no longer awaited once reply text arrives", () => {
    expect(awaitingReply("running", [stored("user"), stored("assistant"), stored("tool")])).toBe(false);
  });

  it("is awaited again after a message that is still being sent", () => {
    expect(awaitingReply("running", [stored("assistant"), local("sending")])).toBe(true);
  });

  it("ignores a message that never reached the heart", () => {
    expect(awaitingReply("running", [stored("assistant"), local("failed")])).toBe(false);
  });

  it("is not awaited from a session that is not running", () => {
    expect(awaitingReply("waiting_user", [stored("user")])).toBe(false);
    expect(awaitingReply(undefined, [])).toBe(false);
  });
});

describe("a tool message", () => {
  it("splits into the tool's name and the stored summary", () => {
    expect(toolLine('Bash {"command":"ls -la"}')).toEqual({ name: "Bash", summary: '{"command":"ls -la"}' });
  });

  it("has an empty summary when only the name was stored", () => {
    expect(toolLine("Read")).toEqual({ name: "Read", summary: "" });
  });
});
