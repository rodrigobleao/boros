import { describe, expect, it } from "vitest";
import { ReadingSchema } from "../reading.ts";

const quietThatKnew = (known: number) => ({ kind: "quiet", since: 5_000, until: 9_000, known });

describe("the count of the signals that a reading knew the cause of", () => {
  it.each([0, 1])("is whole and starts at zero: %d", (known) => {
    expect(ReadingSchema.parse(quietThatKnew(known))).toEqual(quietThatKnew(known));
  });

  it.each([-1, 0.5])("is never a part of a signal or fewer than none: %d", (known) => {
    expect(ReadingSchema.safeParse(quietThatKnew(known)).success).toBe(false);
  });
});
