import { NO_USAGE, SessionRefSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readSessionRef, writeSessionRef } from "../session-ref.ts";
import { SESSION } from "../testing/messages.ts";

describe("the older totals in the name boros keeps for a session", () => {
  it("are read back as they were written, and fit where the kernel carries them", () => {
    const ref = {
      id: SESSION,
      totals: {
        ...NO_USAGE,
        inputTokens: 123_456_789,
        cacheWriteTokens: 9,
        cacheReadTokens: 987_654_321,
        outputTokens: 5,
        costMicroUsd: 12_345_678,
      },
      olderTotals: {
        ...NO_USAGE,
        inputTokens: 123_456_788,
        cacheWriteTokens: 8,
        cacheReadTokens: 987_654_320,
        outputTokens: 4,
        costMicroUsd: 12_345_677,
      },
    };
    const written = writeSessionRef(ref);
    expect(readSessionRef(written)).toEqual(ref);
    expect(SessionRefSchema.parse(written)).toBe(written);
  });

  it("follow the last totals, in the same order of fields", () => {
    const written = `${SESSION}~1~2~3~4~5~6~7~8~9~10`;
    const ref = readSessionRef(written);
    expect(ref).toEqual({
      id: SESSION,
      totals: {
        ...NO_USAGE,
        inputTokens: 1,
        cacheWriteTokens: 2,
        cacheReadTokens: 3,
        outputTokens: 4,
        costMicroUsd: 5,
      },
      olderTotals: {
        ...NO_USAGE,
        inputTokens: 6,
        cacheWriteTokens: 7,
        cacheReadTokens: 8,
        outputTokens: 9,
        costMicroUsd: 10,
      },
    });
    expect(writeSessionRef(ref)).toBe(written);
  });

  it("are not known in a reference of six parts", () => {
    const written = `${SESSION}~1~2~3~4~5`;
    const ref = readSessionRef(written);
    expect(ref).toStrictEqual({
      id: SESSION,
      totals: {
        ...NO_USAGE,
        inputTokens: 1,
        cacheWriteTokens: 2,
        cacheReadTokens: 3,
        outputTokens: 4,
        costMicroUsd: 5,
      },
    });
    expect(writeSessionRef(ref)).toBe(written);
  });

  it.each([
    ["no number", ""],
    ["an empty part", "~"],
    ["four numbers", "~1~2~3~4"],
    ["six numbers", "~1~2~3~4~5~6"],
    ["nine numbers", "~1~2~3~4~5~6~7~8~9"],
    ["eleven numbers", "~1~2~3~4~5~6~7~8~9~10~11"],
    ["fifteen numbers", "~1~2~3~4~5~6~7~8~9~10~11~12~13~14~15"],
    ["a word among five numbers", "~1~x~3~4~5"],
    ["a part left empty among five numbers", "~1~~3~4~5"],
    ["a word in the first group", "~1~x~3~4~5~6~7~8~9~10"],
    ["a word in the second group", "~1~2~3~4~5~6~x~8~9~10"],
    ["a part left empty in the second group", "~1~2~3~4~5~6~~8~9~10"],
    ["a number below zero in the second group", "~1~2~3~4~5~6~-7~8~9~10"],
    ["a number that is not whole in the second group", "~1~2~3~4~5~6~7~8~9~10.5"],
  ])("are not known, and nothing was consumed, in a text with %s, which boros did not write", (_, rest) => {
    expect(readSessionRef(`${SESSION}${rest}`)).toStrictEqual({ id: SESSION, totals: NO_USAGE });
  });
});
