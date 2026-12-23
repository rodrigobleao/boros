import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { markOf, overComment, TAKEN_MARK, takenComment } from "./comments.ts";
import { noticeOf } from "./testing/shop.ts";

const stream = "issue-12";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("what boros writes in an issue, word for word", () => {
  it("says that it took the issue, as which stream, and that it reads nothing written later", () => {
    expect(takenComment(StreamIdSchema.parse(stream))).toBe(
      "boros took this issue as the stream `issue-12`. It read the title, the text and the labels as they were then, and reads nothing that is written here later. How the work ends is said here.",
    );
  });

  it("says up to which tier the change enters the trunk by itself, when a label of the issue named one", () => {
    expect(takenComment(StreamIdSchema.parse(stream), "T0")).toBe(
      "boros took this issue as the stream `issue-12`. It read the title, the text and the labels as they were then, and reads nothing that is written here later. The label `autonomy:T0` lets a change of up to T0 into the trunk by itself. How the work ends is said here.",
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

  it("says why a stream is parked, with the detail shown as it is, and how to take the stream up again", () => {
    const detail =
      "  The gate tests failed.\r\n\r\n@ana see <!-- boros:taken --> ![x](http://example.test/x.png)  ";
    const parked = noticeOf({ stream, ending: "parked", reason: "attempts_exhausted", detail });
    expect(overComment(parked)).toBe(
      [
        "The stream `issue-12` stopped before the trunk, and is parked: `attempts_exhausted`.",
        "",
        "    The gate tests failed.",
        "    ",
        "    @ana see <!-- boros:taken --> ![x](http://example.test/x.png)",
        "",
        "This issue stays open. `boros resume issue-12` takes the stream up again.",
      ].join("\n"),
    );
  });

  it("says of a change that ended above what the request lets in that nothing waits for it, and the two ways to let it in", () => {
    const detail =
      "The change is T3, above the T2 that this request lets into the trunk by itself. .env is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.";
    const above = noticeOf({ stream, ending: "parked", reason: "needs_authorization", detail });
    expect(overComment(above)).toBe(
      [
        "The stream `issue-12` stopped before the trunk, and is parked: `needs_authorization`.",
        "",
        `    ${detail}`,
        "",
        "This issue stays open, and nothing waits for it. `boros authorize issue-12` lets this change into the trunk as it is. A new issue that also carries a label such as `autonomy:T3` asks again, and says what may enter.",
      ].join("\n"),
    );
  });

  it.each([
    ["none", {}],
    ["nothing but spaces", { detail: " \n " }],
  ])("says why a stream is parked and no more, when its detail is %s", (_what, more) => {
    expect(overComment(noticeOf({ stream, ending: "parked", reason: "cancelled", ...more }))).toBe(
      [
        "The stream `issue-12` stopped before the trunk, and is parked: `cancelled`.",
        "",
        "This issue stays open. `boros resume issue-12` takes the stream up again.",
      ].join("\n"),
    );
  });

  it("says that the reason is not known when the notice names none", () => {
    expect(overComment(noticeOf({ stream, ending: "parked" }))).toContain("and is parked: `unknown`.");
  });
});

describe("the mark of a comment of boros", () => {
  it("is a comment of the page, which whoever reads the issue does not see", () => {
    expect(TAKEN_MARK).toBe("<!-- boros:taken -->");
  });

  it("names the notice of the end it marks, so that each end of a stream is said once", () => {
    expect(markOf(noticeOf({ stream, ending: "merged" }))).toBe("<!-- boros:merged effect-1 -->");
    expect(markOf(noticeOf({ stream, ending: "parked", id: "effect-2" }))).toBe(
      "<!-- boros:parked effect-2 -->",
    );
  });
});
