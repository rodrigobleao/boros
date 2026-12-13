import { describe, expect, it } from "vitest";
import { ChatQueue } from "./chat-queue";

function setup(interrupt: () => Promise<void> = async () => {}) {
  const sent: string[] = [];
  const stopped: string[] = [];
  const queue = new ChatQueue({
    send: (_s, text) => void sent.push(text),
    interrupt: async (s) => {
      await interrupt();
      stopped.push(s);
    },
  });
  return { queue, sent, stopped };
}

describe("messages written while the head works", () => {
  it("sends at once when the head is idle", () => {
    const t = setup();
    t.queue.submit("s", "hello", false);
    expect(t.sent).toEqual(["hello"]);
    expect(t.queue.of("s")).toEqual([]);
  });

  it("queues while the head works and delivers once the turn ends", () => {
    const t = setup();
    t.queue.submit("s", "first", true);
    t.queue.submit("s", "second", true);
    expect(t.sent).toEqual([]);
    expect(t.queue.of("s").map((m) => m.text)).toEqual(["first", "second"]);
    t.queue.flush("s");
    expect(t.sent).toEqual(["first\n\nsecond"]);
    expect(t.queue.of("s")).toEqual([]);
  });

  it("keeps order: a new message waits behind the queue even when the head is idle", () => {
    const t = setup();
    t.queue.submit("s", "first", true);
    t.queue.submit("s", "second", false);
    expect(t.sent).toEqual([]);
    t.queue.flush("s");
    expect(t.sent).toEqual(["first\n\nsecond"]);
  });

  it("interrupts the turn on request and then delivers", async () => {
    const t = setup();
    t.queue.submit("s", "now", true);
    await t.queue.interruptAndFlush("s");
    expect(t.stopped).toEqual(["s"]);
    expect(t.sent).toEqual(["now"]);
  });

  it("keeps the queue when the interrupt fails", async () => {
    const t = setup(async () => {
      throw new Error("down");
    });
    t.queue.submit("s", "now", true);
    await expect(t.queue.interruptAndFlush("s")).rejects.toThrow("down");
    expect(t.sent).toEqual([]);
    expect(t.queue.of("s")).toHaveLength(1);
  });

  it("removes one queued message", () => {
    const t = setup();
    t.queue.submit("s", "a", true);
    t.queue.submit("s", "b", true);
    const [a] = t.queue.of("s");
    expect(a && t.queue.remove("s", a.id)).toBe(true);
    t.queue.flush("s");
    expect(t.sent).toEqual(["b"]);
  });

  it("keeps each session's queue apart and notifies listeners", () => {
    const t = setup();
    let calls = 0;
    t.queue.subscribe(() => void calls++);
    t.queue.submit("a", "x", true);
    t.queue.flush("b");
    expect(t.queue.of("b")).toEqual([]);
    expect(calls).toBe(1);
  });
});
