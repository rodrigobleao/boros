import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { IdeaStore } from "./store";

describe("the idea store", () => {
  it("keeps the first copy of an id", () => {
    const store = new IdeaStore(new Db(":memory:"));
    store.create("app", "idea-0001", "first");
    expect(store.create("app", "idea-0001", "second").text).toBe("first");
    expect(store.open("app")).toHaveLength(1);
  });

  it("keeps a deleted idea's id without its text, so the same id stores nothing again", () => {
    const store = new IdeaStore(new Db(":memory:"));
    store.create("app", "idea-0001", "first");
    expect(store.delete("app", "idea-0001")).toBe(true);
    expect(store.delete("app", "idea-0001")).toBe(false);
    expect(store.create("app", "idea-0001", "first")).toMatchObject({ status: "deleted", text: "" });
    expect(store.open("app")).toEqual([]);
  });

  it("reopens an idea only for the chat that interviewed it", () => {
    const store = new IdeaStore(new Db(":memory:"));
    store.create("app", "idea-0001", "first");
    store.interview("app", "idea-0001", "chat-1");
    expect(store.reopen("idea-0001", "chat-2")).toBe(false);
    expect(store.reopen("idea-0001", "chat-1")).toBe(true);
    expect(store.open("app").map((i) => i.id)).toEqual(["idea-0001"]);
  });
});
