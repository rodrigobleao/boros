import { describe, expect, it } from "vitest";
import { commitLinesAskedIn } from "../commit-lines.ts";

describe("the lines that an intent asks for in the commit message", () => {
  it.each([
    ["in a sentence", "Sell books. Refs #2298. Keep the prices.", ["Refs #2298"]],
    ["on a line of its own", "Sell books.\n\nRefs #2298\n\nKeep the prices.", ["Refs #2298"]],
    ["at the very end", "Sell books. Refs #7", ["Refs #7"]],
    ["at the very start", "Refs #7: sell books.", ["Refs #7"]],
    ["quoted as code", "End the message with `Refs #7`.", ["Refs #7"]],
    ["cut by the end of a line", "Sell books. Refs\n  #7.", ["Refs #7"]],
    [
      "in the order the intent names them",
      "Refs #40, Refs #3.\nRefs #12",
      ["Refs #40", "Refs #3", "Refs #12"],
    ],
    ["twice, written once", "Refs #7. Refs #8. As said, Refs #7.", ["Refs #7", "Refs #8"]],
  ])("are found %s", (_where, intent, lines) => {
    expect(commitLinesAskedIn(intent)).toEqual(lines);
  });

  it("are the first ones that a message has room for when an intent asks for more", () => {
    const fitting = 181;
    const asked = Array.from({ length: fitting + 1 }, (_, index) => `Refs #${1_000 + index}`);
    expect(commitLinesAskedIn(asked.slice(0, fitting).join(" "))).toEqual(asked.slice(0, fitting));
    expect(commitLinesAskedIn(asked.join(" "))).toEqual(asked.slice(0, fitting));
  });

  it.each(["Closes", "Fixes", "Resolves"])("are none for %s before the number of an issue", (word) => {
    expect(commitLinesAskedIn(`Sell books. ${word} #7.\n\n${word} #8`)).toEqual([]);
  });

  it("are only the ones that close no issue when an intent mixes them with closing ones", () => {
    const intent = "Resolves #4, Refs #4 and Fixes #3.\nCloses #12, Refs #1. Closes\n#1.";
    expect(commitLinesAskedIn(intent)).toEqual(["Refs #4", "Refs #1"]);
  });

  it.each([
    ["an intent that names no issue", "Sell books."],
    ["an issue with no word before it", "Sell books, as #7 says."],
    ["a word with no number", "The message ends with `Refs #<n>`."],
    ["a word stuck to the number", "Refs#7"],
    ["a verb of the sentence", "The change that fixes #7 broke it."],
    ["the end of a longer word", "CrossRefs #7"],
    ["a number that goes on as a word", "Refs #7th"],
    ["no intent at all", undefined],
  ])("are none for %s", (_what, intent) => {
    expect(commitLinesAskedIn(intent)).toEqual([]);
  });
});
