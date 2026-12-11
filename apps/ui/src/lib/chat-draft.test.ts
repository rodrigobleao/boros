import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatDrafts, type DraftStorage } from "./chat-draft";
import { EMPTY, settle } from "./composer-command";

function fakeStorage(): DraftStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

/** What a reload starts with: nothing in memory, the same device storage. */
const open = (storage: DraftStorage) => new ChatDrafts(() => storage);

const write = (drafts: ChatDrafts, chat: string, text: string) =>
  drafts.update(chat, (c) => ({ ...c, text }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("chat drafts", () => {
  it("keeps the unsent text when the user leaves a chat and opens it again", () => {
    const drafts = open(fakeStorage());
    write(drafts, "a", "half a thought");
    drafts.get("b");

    expect(drafts.get("a").text).toBe("half a thought");
  });

  it("shows the unsent text after a reload", () => {
    const storage = fakeStorage();
    write(open(storage), "a", "half a thought");

    expect(open(storage).get("a")).toEqual({ ...EMPTY, text: "half a thought" });
  });

  it("keeps the armed command with its argument, with the slash menu closed", () => {
    const storage = fakeStorage();
    open(storage).update("a", () => ({ text: "UI-1", armed: "bite", menu: 1 }));

    expect(open(storage).get("a")).toEqual({ text: "UI-1", armed: "bite", menu: null });
  });

  it("keeps each chat's own draft", () => {
    const storage = fakeStorage();
    const drafts = open(storage);
    write(drafts, "a", "for a");
    write(drafts, "b", "for b");

    const reloaded = open(storage);
    expect([reloaded.get("a").text, reloaded.get("b").text]).toEqual(["for a", "for b"]);
  });

  it("clears the draft once the message is sent", () => {
    const storage = fakeStorage();
    const drafts = open(storage);
    write(drafts, "a", "ship it");
    const sent = drafts.get("a");

    drafts.update("a", (c) => settle(c, sent));

    expect(open(storage).get("a")).toEqual(EMPTY);
    expect(storage.values.size).toBe(0);
  });

  it("keeps nothing on the device before the chat is known", () => {
    const storage = fakeStorage();
    open(storage).update(undefined, (c) => ({ ...c, text: "early" }));

    expect(storage.values.size).toBe(0);
  });

  it("tells the screen about a change, and answers the same object until one happens", () => {
    const drafts = open(fakeStorage());
    const listener = vi.fn();
    drafts.subscribe(listener);
    const before = drafts.get("a");
    expect(drafts.get("a")).toBe(before);

    write(drafts, "a", "x");

    expect(listener).toHaveBeenCalledOnce();
    expect(drafts.get("a")).not.toBe(before);
  });

  it("starts empty on a stored value that is not a draft", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const storage = fakeStorage();
    write(open(storage), "a", "x");
    for (const key of storage.values.keys()) storage.values.set(key, '{"text":1}');

    expect(open(storage).get("a")).toEqual(EMPTY);
  });

  it("still keeps drafts in memory when the browser blocks storage", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const drafts = new ChatDrafts(() => {
      throw new Error("SecurityError");
    });
    write(drafts, "a", "still here");

    expect(drafts.get("a").text).toBe("still here");
    expect(warn).toHaveBeenCalled();
  });
});
