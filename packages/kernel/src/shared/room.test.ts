import { describe, expect, it } from "vitest";
import { mostCharsOfEachText } from "./room.ts";

describe("the room that each of several texts gets", () => {
  it.each([
    { lengths: [], room: 10, most: 10, what: "all of it, when there is no text" },
    { lengths: [4, 6], room: 10, most: 10, what: "all of it, when together they just fit" },
    { lengths: [5, 6], room: 10, most: 5, what: "an equal share, when none is shorter than its share" },
    { lengths: [9, 1, 9], room: 11, most: 5, what: "an equal share of what the shorter ones leave" },
    { lengths: [30, 2, 30, 4], room: 21, most: 7, what: "a whole number of characters" },
  ])("is $what", ({ lengths, room, most }) => {
    expect(mostCharsOfEachText(lengths, room)).toBe(most);
  });
});
