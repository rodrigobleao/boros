import { type Notice, NoticeSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { chatMessageOf } from "./chat-message.ts";

const base = {
  id: "effect-1",
  organization: "acme",
  project: "shop",
  stream: "books",
  sessions: 2,
  usage: {
    inputTokens: 10,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 5,
    costMicroUsd: 1_234_000,
    durationMs: 9,
    turns: 2,
  },
  at: 1_766_000_000_000,
};

const merged: Notice = NoticeSchema.parse({
  ...base,
  ending: "merged",
  commit: "abcdef01".repeat(5),
});
const parked: Notice = NoticeSchema.parse({
  ...base,
  ending: "parked",
  reason: "needs_authorization",
  detail: "The plan touches billing.\nSecond line.",
});

describe("the chat message of a notice, word for word", () => {
  it("is one line for work in the trunk: the stream, the commit as the command line shows it, the cost in cents", () => {
    expect(chatMessageOf(merged)).toBe(
      "Stream shop/books is in the trunk as abcdef01ab. Cost: $1.23. Notice effect-1.",
    );
  });

  it("says of work in the trunk that changed nothing that the request already held, on the same line", () => {
    const held = NoticeSchema.parse({
      ...base,
      ending: "merged",
      commit: "abcdef01".repeat(5),
      changedNothing: true,
    });
    expect(chatMessageOf(held)).toBe(
      "Stream shop/books is in the trunk as abcdef01ab: the request already held, nothing was changed. Cost: $1.23. Notice effect-1.",
    );
    expect(chatMessageOf(merged)).not.toContain("already held");
  });

  it("is two lines for parked work: the stream and the cost, then the reason and the detail on one line", () => {
    expect(chatMessageOf(parked)).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: needs_authorization: The plan touches billing. Second line. Notice effect-1.",
    );
  });

  it("says what a gate printed after the words that lead to it, when that starts with an empty line", () => {
    const detail =
      "The gate tests failed. It reported: \n RUN  /shop\n\n FAIL  src/price.test.ts\r\nexpected 12 to be 13\nexit code 1";
    expect(
      chatMessageOf(NoticeSchema.parse({ ...base, ending: "parked", reason: "attempts_exhausted", detail })),
    ).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: attempts_exhausted: The gate tests failed. It reported: RUN /shop FAIL src/price.test.ts expected 12 to be 13 exit code 1. Notice effect-1.",
    );
  });

  it("gives the reason alone when the detail says nothing, and cuts the space around what it says", () => {
    const withDetail = (detail: string) =>
      chatMessageOf(NoticeSchema.parse({ ...base, ending: "parked", reason: "conflict", detail }));
    expect(withDetail("  \n ")).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: conflict. Notice effect-1.",
    );
    expect(withDetail("  Two streams, one line.  \n")).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: conflict: Two streams, one line. Notice effect-1.",
    );
    expect(withDetail("No period at its end\n")).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: conflict: No period at its end. Notice effect-1.",
    );
  });

  it("says of parked work that names no reason that the reason is unknown", () => {
    expect(chatMessageOf(NoticeSchema.parse({ ...base, ending: "parked" }))).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: unknown. Notice effect-1.",
    );
  });
});

describe("the chat message of a notice", () => {
  it("names the stream, the ending, the commit and the cost of work in the trunk", () => {
    const text = chatMessageOf(merged);
    expect(text).toContain("shop/books");
    expect(text).toContain("in the trunk");
    expect(text).toContain("abcdef01ab");
    expect(text).not.toContain(merged.commit ?? "unset");
    expect(text).toContain("$1.23");
  });

  it("gives the reason and the detail of parked work, and no commit", () => {
    const text = chatMessageOf(parked);
    expect(text).toContain("parked");
    expect(text).toContain("needs_authorization");
    expect(text).toContain("The plan touches billing. Second line.");
    expect(text).not.toContain(" as ");
  });

  it("is parked without a detail when there is none", () => {
    const text = chatMessageOf(
      NoticeSchema.parse({ ...base, ending: "parked", reason: "needs_authorization" }),
    );
    expect(text).toContain("Reason: needs_authorization");
    expect(text).not.toContain(": undefined");
  });

  it("escapes the markup of the chat in what an agent wrote", () => {
    const text = chatMessageOf(
      NoticeSchema.parse({
        ...base,
        ending: "parked",
        reason: "needs_authorization",
        detail: "<!channel> see <https://evil.example|console> & more",
      }),
    );
    expect(text).not.toContain("<");
    expect(text).not.toContain(">");
    expect(text).toContain("&lt;!channel&gt; see &lt;https://evil.example|console&gt; &amp; more");
  });

  it("ends with the id of its notice, in the trunk or parked, so that a repeat can be told", () => {
    const other = (notice: Notice) => NoticeSchema.parse({ ...notice, id: "effect-2" });
    expect(chatMessageOf(merged).endsWith(" Notice effect-1.")).toBe(true);
    expect(chatMessageOf(parked).endsWith(" Notice effect-1.")).toBe(true);
    expect(chatMessageOf(other(merged)).endsWith(" Notice effect-2.")).toBe(true);
    expect(chatMessageOf(other(parked)).endsWith(" Notice effect-2.")).toBe(true);
  });

  it("is at most two lines", () => {
    expect(chatMessageOf(merged).split("\n").length).toBeLessThanOrEqual(2);
    expect(chatMessageOf(parked).split("\n").length).toBeLessThanOrEqual(2);
  });
});
