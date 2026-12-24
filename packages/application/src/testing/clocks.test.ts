import { EffectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { sequentialIds } from "./clocks.ts";

describe("the ids of the tests", () => {
  it("give a text the same id, in any source and whatever its prefix, and another text another id", () => {
    const one = sequentialIds("first");
    const other = sequentialIds("second");
    const books = one.of("the end of books");

    expect(other.of("the end of books")).toBe(books);
    expect(one.of("the end of maps")).not.toBe(books);
    expect(EffectIdSchema.parse(books)).toBe(books);
    expect(EffectIdSchema.parse(one.of("the end of maps"))).toBe(one.of("the end of maps"));
  });

  it("count up from their prefix, apart from the ids of texts", () => {
    const ids = sequentialIds("first");
    expect([ids.next(), ids.next()]).toEqual(["first-1", "first-2"]);
    expect(ids.of("first-3")).not.toBe(ids.next());
  });
});
