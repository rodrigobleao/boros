import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { evenOutIdsAndNumbers } from "../shared-cause.ts";

const streams = ["books", "42"].map((id) => StreamIdSchema.parse(id));

describe("a text whose ids and numbers are evened out", () => {
  it.each([
    ["the name of a stream it is given", "The push of boros/books failed.", "The push of boros/# failed."],
    ["an id of boros", "It lost 3f2504e0-4f89-41d3-9a0c-0305e82c3301.", "It lost #."],
    ["a whole commit", `It stands on ${"ab".repeat(20)}.`, "It stands on #."],
    ["the beginning of a commit", "It stands on 9f86d08.", "It stands on #."],
    ["an address", "It aborted at 0xdead.", "It aborted at #."],
    ["numbers, on the first line too", "exit code 134\nafter 1.5s", "exit code #\nafter #s"],
    ["a stream that is named by a number", "The stream 42 is gone.", "The stream # is gone."],
  ])("holds a mark in the place of %s", (_what, text, evened) => {
    expect(evenOutIdsAndNumbers(text, streams)).toBe(evened);
  });

  it("keeps every other word, and the name of a stream it is not given", () => {
    const text = "The bookshop named maps is bad.";
    expect(evenOutIdsAndNumbers(text, streams)).toBe(text);
  });
});
