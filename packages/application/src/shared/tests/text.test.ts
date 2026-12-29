import { describe, expect, it } from "vitest";
import { keepFirstTextsThatFit } from "../text.ts";

describe("the first texts that fit in a room", () => {
  it("are all of them when they fill it to the last character, with what is put between them", () => {
    expect(keepFirstTextsThatFit(["abc", "def", "gh"], ", ", 12)).toEqual(["abc", "def", "gh"]);
    expect(keepFirstTextsThatFit(["abc", "def", "gh"], ", ", 11)).toEqual(["abc", "def"]);
  });

  it("end at the first one that does not fit, though a later one would", () => {
    expect(keepFirstTextsThatFit(["a", "long", "b"], "", 3)).toEqual(["a"]);
    expect(keepFirstTextsThatFit(["long", "b"], "", 3)).toEqual([]);
  });

  it("are none of none", () => {
    expect(keepFirstTextsThatFit([], ", ", 0)).toEqual([]);
  });
});
