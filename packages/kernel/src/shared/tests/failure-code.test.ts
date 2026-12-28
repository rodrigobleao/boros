import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { failedWith, isAbsence, PRESENT_CODE } from "../failure-code.ts";

const notAnObject = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.string(),
  fc.integer(),
  fc.boolean(),
);

describe("what code a failure was given", () => {
  it("is the code of a failure that carries that code, and no other", async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (code, other) => {
        const failure = Object.assign(new Error("failed"), { code });
        return failedWith(failure, code) && failedWith(failure, other) === (code === other);
      }),
    );
  });

  it("is no code for a failure that carries none, or a code that is not text", async () => {
    await fc.assert(
      fc.property(fc.string(), notAnObject, (code, given) => {
        return (
          !failedWith(new Error("failed"), code) && !failedWith({ code: 1 }, code) && !failedWith(given, code)
        );
      }),
    );
  });

  it("is absence only for ENOENT", () => {
    expect(isAbsence({ code: "ENOENT" })).toBe(true);
    expect(isAbsence({ code: PRESENT_CODE })).toBe(false);
    expect(isAbsence({ code: "EACCES" })).toBe(false);
    expect(isAbsence(new Error("ENOENT"))).toBe(false);
    expect(PRESENT_CODE).toBe("EEXIST");
  });
});
