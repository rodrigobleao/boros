import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodSays } from "./zod-says.ts";

const RowSchema = z.object({
  name: z.string("a name is a text").max(2, "a name is short"),
  parts: z.array(z.object({ size: z.number("a size is a number") })),
});
const WholeSchema = z.object({}, "a row is an object");

describe("what zod says of a value that a schema refuses", () => {
  it("is the message at the field that is named, by its whole path, among the others", () => {
    const row = { name: "abc", parts: [{ size: 1 }, { size: "big" }] };

    expect(zodSays(RowSchema, row, "name")).toBe("a name is short");
    expect(zodSays(RowSchema, row, "parts.1.size")).toBe("a size is a number");
  });

  it("is the message of the value as a whole when no field is named", () => {
    expect(zodSays(WholeSchema, "a row")).toBe("a row is an object");
  });

  it("is no answer for a field with nothing wrong, nor for a value that the schema takes", () => {
    expect(() => zodSays(RowSchema, { name: "abc", parts: [] }, "parts")).toThrow(
      'The schema finds nothing wrong at "parts".',
    );
    expect(() => zodSays(RowSchema, { parts: [] })).toThrow('The schema finds nothing wrong at "".');
    expect(() => zodSays(RowSchema, { name: "ab", parts: [] }, "name")).toThrow(
      'The schema finds nothing wrong at "name".',
    );
  });
});
