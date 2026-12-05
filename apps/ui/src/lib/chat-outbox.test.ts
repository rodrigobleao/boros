import type { ChatMessage } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import { Outbox, sendMark, timeline } from "./chat-outbox";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");

const message = (id: string, role: ChatMessage["role"], value: string, at = NOW): ChatMessage => ({
  id,
  sessionId: "s",
  role,
  text: value,
  at: new Date(at).toISOString(),
});

function setup() {
  const calls: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  const request = vi.fn(
    (_method: string, _path: string, _body?: unknown) =>
      new Promise<unknown>((resolve, reject) => calls.push({ resolve: () => resolve({ ok: true }), reject })),
  );
  const outbox = new Outbox({ request, now: () => NOW });
  const entry = (i = 0) => {
    const e = outbox.snapshot()[i];
    if (!e) throw new Error(`no entry ${i}`);
    return e;
  };
  const shown = (messages: ChatMessage[]) =>
    timeline(messages, outbox.snapshot()).map((i) =>
      i.kind === "stored" ? i.message.id : `local:${i.entry.text}`,
    );
  const call = (i: number) => {
    const c = calls[i];
    if (!c) throw new Error(`no call ${i}`);
    return c;
  };
  return { outbox, request, entry, shown, call };
}

describe("sending a chat message", () => {
  it("shows the message at once with one tick", () => {
    const { outbox, request, entry, shown } = setup();
    void outbox.send("s", "hello", [message("1", "assistant", "hi")]);
    expect(shown([message("1", "assistant", "hi")])).toEqual(["1", "local:hello"]);
    expect(sendMark(entry().state)).toBe("✓");
    expect(request).toHaveBeenCalledWith("POST", "/api/chat", { sessionId: "s", text: "hello" });
  });

  it("shows two ticks once the heart accepts it", async () => {
    const { outbox, entry, call } = setup();
    const sent = outbox.send("s", "hello", []);
    call(0).resolve();
    await sent;
    expect(sendMark(entry().state)).toBe("✓✓");
  });

  it("keeps the heart's error on a message that failed", async () => {
    const { outbox, entry, call } = setup();
    const sent = outbox.send("s", "hello", []);
    call(0).reject(new Error("unknown session"));
    await sent;
    expect(entry().state).toEqual({ status: "failed", error: "unknown session" });
  });

  it("sends a failed message again", async () => {
    const { outbox, request, entry, call } = setup();
    const sent = outbox.send("s", "hello", []);
    call(0).reject(new Error("offline"));
    await sent;
    const again = outbox.resend(entry().key, []);
    expect(sendMark(entry().state)).toBe("✓");
    call(1).resolve();
    await again;
    expect(sendMark(entry().state)).toBe("✓✓");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not send twice when resend is tapped twice", async () => {
    const { outbox, request, entry, call } = setup();
    const sent = outbox.send("s", "hello", []);
    call(0).reject(new Error("offline"));
    await sent;
    void outbox.resend(entry().key, []);
    void outbox.resend(entry().key, []);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("tells subscribers about every change", async () => {
    const { outbox, call } = setup();
    const listener = vi.fn();
    outbox.subscribe(listener);
    const sent = outbox.send("s", "hello", []);
    call(0).resolve();
    await sent;
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("the heart's stored copy", () => {
  it("replaces the optimistic message", () => {
    const { outbox, shown } = setup();
    void outbox.send("s", "hello", []);
    const stored = [message("1", "user", "hello")];
    expect(shown(stored)).toEqual(["1"]);
    outbox.settle("s", stored);
    expect(outbox.snapshot()).toEqual([]);
  });

  it("is not confused with an identical earlier message", () => {
    const { outbox, shown } = setup();
    const before = [message("1", "user", "yes")];
    void outbox.send("s", "yes", before);
    expect(shown(before)).toEqual(["1", "local:yes"]);
  });

  it("replaces only one of two identical messages", () => {
    const { outbox, shown } = setup();
    void outbox.send("s", "yes", []);
    void outbox.send("s", "yes", []);
    const stored = [message("1", "user", "yes")];
    expect(shown(stored)).toEqual(["1", "local:yes"]);
    outbox.settle("s", stored);
    outbox.settle("s", stored);
    expect(outbox.snapshot()).toHaveLength(1);
  });

  it("replaces the message being sent rather than an older failed one", async () => {
    const { outbox, call } = setup();
    const first = outbox.send("s", "yes", []);
    call(0).reject(new Error("offline"));
    await first;
    void outbox.send("s", "yes", []);
    outbox.settle("s", [message("1", "user", "yes")]);
    expect(outbox.snapshot().map((e) => e.state.status)).toEqual(["failed"]);
  });

  it("is recognised when the heart masked a secret in it", () => {
    const { outbox, shown } = setup();
    void outbox.send("s", "use password=hunter2hunter2 now", []);
    expect(shown([message("1", "user", "use password=[REDACTED] now")])).toEqual(["1"]);
  });

  it("is recognised by its time when the list had not loaded yet", () => {
    const { outbox, shown } = setup();
    void outbox.send("s", "yes", undefined);
    const old = message("1", "user", "yes", NOW - 3_600_000);
    expect(shown([old])).toEqual(["1", "local:yes"]);
    expect(shown([old, message("2", "user", "yes")])).toEqual(["1", "2"]);
  });

  it("of another session leaves the message alone", () => {
    const { outbox } = setup();
    void outbox.send("s", "hello", []);
    outbox.settle("other", [message("1", "user", "hello")]);
    expect(outbox.snapshot()).toHaveLength(1);
  });

  it("keeps a message without a stored copy above the replies that follow it", () => {
    const { outbox, shown } = setup();
    const before = [message("1", "assistant", "question?")];
    void outbox.send("s", "answer", before);
    expect(shown([...before, message("2", "assistant", "thanks")])).toEqual(["1", "local:answer", "2"]);
  });
});
