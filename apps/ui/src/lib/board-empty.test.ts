import { describe, expect, it } from "vitest";
import { createCardTarget, parseChatSearch, starterText } from "./board-empty";

describe("create new card", () => {
  it("opens the project's head chat with the starter text", () => {
    const target = createCardTarget("app");
    expect(target).toMatchObject({ to: "/p/$project", params: { project: "app" } });
    expect(starterText(parseChatSearch({ ...target.search }))).toBe("Create a new card: ");
  });

  it("starts nothing for a plain or unknown chat address", () => {
    expect(starterText(parseChatSearch({}))).toBeUndefined();
    expect(parseChatSearch({ compose: "rm -rf" })).toEqual({});
  });
});
