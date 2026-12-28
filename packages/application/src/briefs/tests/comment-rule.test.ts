import { describe, expect, it } from "vitest";
import { extractCommentRule } from "../comment-rule.ts";

describe("the rule on comments in the guide of a project", () => {
  it("is each paragraph and each list item that speaks of comments, whole and in order, and nothing else", () => {
    const guide = `# Working here

Run the tests
before you finish.

Write no comments:
a name says what the code does.

- Use tabs.
- A file has at most 300 lines
  (a comment of several lines is one).
- Name every value.
* Delete a stale comment.
+ A comment is one line.
1. Read the code.
2. Comments that repeat it go.
3) Commented code goes too.

Ship small changes.
`;
    expect(extractCommentRule(guide)).toBe(
      [
        "Write no comments:\na name says what the code does.",
        "- A file has at most 300 lines\n  (a comment of several lines is one).",
        "* Delete a stale comment.",
        "+ A comment is one line.",
        "2. Comments that repeat it go.",
        "3) Commented code goes too.",
      ].join("\n\n"),
    );
  });

  it.each([
    ["A comment is one line.", true],
    ["Comments are in English.", true],
    ["Leave no commented code.", true],
    ["Avoid commenting the obvious.", true],
    ["Ask the commentator.", false],
    ["Run uncomment.sh first.", false],
    ["Use tabs.", false],
    ["", false],
  ])("is found by the word and not by a part of another: %j", (guide, speaks) => {
    expect(extractCommentRule(guide)).toBe(speaks ? guide : undefined);
  });

  it("takes neither a heading nor what stands beside it on the next line", () => {
    expect(extractCommentRule("Use tabs.\n## Comments\nKeep names whole.")).toBeUndefined();
    expect(extractCommentRule("### Style\nWrite no comments.\n### Names\nKeep them whole.")).toBe(
      "Write no comments.",
    );
  });

  it.each([
    "#12 asks it.",
    "-Werror holds it.",
    "A name - a whole one - says it.",
    "The label # says it.",
    "Put ``` around code.",
  ])("goes on in the next line of its paragraph, also when that line is: %s", (nextLine) => {
    const paragraph = `Write no comments.\n${nextLine}\nThat is all.`;
    expect(extractCommentRule(paragraph)).toBe(paragraph);
  });

  it("is an item of a list inside a list, without the one around it", () => {
    expect(extractCommentRule("- Style:\n  - Use tabs.\n  - Write no comments.\n")).toBe(
      "- Write no comments.",
    );
  });

  it.each(["```", "~~~"])("leaves out the code of an example between %s", (fence) => {
    const guide = `Set it up:\n${fence}sh\n# a comment of the example\n\nrun comment\n${fence}\nWrite no comments.\n\nUse tabs.`;
    expect(extractCommentRule(guide)).toBe("Write no comments.");
  });

  it("leaves out an example inside a list item, and reads on after it", () => {
    const guide = "- Set it up:\n  ```sh\n  git comment\n  ```\n- Write no comments.";
    expect(extractCommentRule(guide)).toBe("- Write no comments.");
  });

  it("is the same in a guide whose lines end as on Windows", () => {
    expect(extractCommentRule("Use tabs.\r\n\r\nWrite no comments\r\nat all.\r\n")).toBe(
      "Write no comments\nat all.",
    );
  });

  it("is told whole up to its limit, and cut with a mark past it", () => {
    const longRule = (chars: number) => "No comments. ".padEnd(chars, "x");

    expect(extractCommentRule(longRule(1_499))).toBe(longRule(1_499));
    expect(extractCommentRule(longRule(1_500))).toBe(longRule(1_500));
    expect(extractCommentRule(longRule(1_501))).toBe(`${longRule(1_494)} [cut]`);
  });
});
