import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { noticeOf } from "../../testing/shop.ts";
import {
  markOf,
  overComment,
  TAKEN_MARK,
  TOO_LONG_MARK,
  takenComment,
  writeTooLongComment,
} from "../comments.ts";

const stream = "issue-12";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("what boros writes in an issue, word for word", () => {
  it("says of an issue that is too long how long it is, how much boros takes, that it cuts nothing, and what gets it taken", () => {
    expect(writeTooLongComment(200_001)).toBe(
      "boros did not take this issue: its title, its text and the comments of whoever may ask for work have 200,001 characters together, the most that boros takes is 200,000, and it cuts no request. Once they are shorter, boros takes it by itself.",
    );
  });

  it("says that it took the issue, as which stream, and that it reads nothing written later", () => {
    expect(takenComment(StreamIdSchema.parse(stream))).toBe(
      "boros took this issue as the stream `issue-12`. It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later. How the work ends is said here.",
    );
  });

  it("says up to which tier the change enters the trunk by itself, when a label of the issue named one", () => {
    expect(takenComment(StreamIdSchema.parse(stream), "T0")).toBe(
      "boros took this issue as the stream `issue-12`. It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later. The label `autonomy:T0` lets a change of up to T0 into the trunk by itself. How the work ends is said here.",
    );
  });

  it("says that the work is in the trunk, and as which commit", () => {
    expect(overComment(noticeOf({ stream, ending: "merged", commit: COMMIT }))).toBe(
      `The work of the stream \`issue-12\` is in the trunk, as the commit ${COMMIT}.`,
    );
  });

  it("says of work in the trunk that changed nothing that the request already held", () => {
    expect(overComment(noticeOf({ stream, ending: "merged", commit: COMMIT, changedNothing: true }))).toBe(
      `The work of the stream \`issue-12\` is in the trunk, as the commit ${COMMIT}. The request already held, and nothing was changed.`,
    );
  });

  it("says that the work is in the trunk when the notice names no commit", () => {
    expect(overComment(noticeOf({ stream, ending: "merged" }))).toBe(
      "The work of the stream `issue-12` is in the trunk.",
    );
  });

  it("says why a stream is parked in the words of boros, and how to take the stream up again", () => {
    const parked = noticeOf({ stream, ending: "parked", reason: "attempts_exhausted" });
    expect(overComment(parked)).toBe(
      [
        "The stream `issue-12` stopped before the trunk, and is parked: `attempts_exhausted`.",
        "",
        "Why: the work on one of its steps failed as many times as it may.",
        "",
        "This issue stays open. `boros resume issue-12` takes the stream up again.",
      ].join("\n"),
    );
  });

  it("says of a change that ended above what the request lets in that nothing waits for it, and the two ways to let it in", () => {
    expect(overComment(noticeOf({ stream, ending: "parked", reason: "needs_authorization" }))).toBe(
      [
        "The stream `issue-12` stopped before the trunk, and is parked: `needs_authorization`.",
        "",
        "Why: the change is riskier than its request lets in, and nobody let it in.",
        "",
        "This issue stays open, and nothing waits for it. `boros authorize issue-12` lets this change into the trunk as it is. A new issue that also carries a label such as `autonomy:T3` asks again, and says what may enter.",
      ].join("\n"),
    );
  });

  it("writes no part of what a gate printed, whatever the detail of the notice holds", () => {
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const printed = [
      "/home/ana/shop/src/pay.test.ts:12",
      `Unauthorized: ${key}`,
      "@ana <!-- boros:taken -->",
    ];
    const detail = `The gate tests failed. It reported: ${printed.join("\n")}`;
    const parts = { stream, ending: "parked", reason: "attempts_exhausted" } as const;
    const written = overComment(noticeOf({ ...parts, detail }));
    for (const part of [...printed, key, "ghp", "a1B2", "/home", "pay.test.ts", "Unauthorized", "@ana"]) {
      expect(written).not.toContain(part);
    }
    expect(written).toBe(overComment(noticeOf(parts)));
  });

  it("says that the reason is not known, and no more, when the notice names none", () => {
    expect(overComment(noticeOf({ stream, ending: "parked", detail: "1 failed" }))).toBe(
      [
        "The stream `issue-12` stopped before the trunk, and is parked: `unknown`.",
        "",
        "This issue stays open. `boros resume issue-12` takes the stream up again.",
      ].join("\n"),
    );
  });
});

describe("the mark of a comment of boros", () => {
  it("is a comment of the page, which whoever reads the issue does not see", () => {
    expect(TAKEN_MARK).toBe("<!-- boros:taken -->");
    expect(TOO_LONG_MARK).toBe("<!-- boros:too-long -->");
  });

  it("names the notice of the end it marks, so that each end of a stream is said once", () => {
    expect(markOf(noticeOf({ stream, ending: "merged" }))).toBe("<!-- boros:merged effect-1 -->");
    expect(markOf(noticeOf({ stream, ending: "parked", id: "effect-2" }))).toBe(
      "<!-- boros:parked effect-2 -->",
    );
  });
});
