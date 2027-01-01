import { describe, expect, it } from "vitest";
import { ForgeSilenceSchema } from "../remote-checks.ts";

const SILENCE = { since: 60_000, firstFailure: "The read of the checks ran out of time." };

describe("a silence of the forge, read back", () => {
  it("says since when it lasts and in what words the first call failed", () => {
    expect(ForgeSilenceSchema.parse(SILENCE)).toStrictEqual(SILENCE);
  });

  it.each([
    ["no instant", { firstFailure: SILENCE.firstFailure }],
    ["an instant that is none", { ...SILENCE, since: "noon" }],
    ["no words", { since: SILENCE.since }],
    ["words that are no text", { ...SILENCE, firstFailure: 5 }],
  ])("is refused with %s", (_, kept) => {
    expect(ForgeSilenceSchema.safeParse(kept).success).toBe(false);
  });
});
