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
});
