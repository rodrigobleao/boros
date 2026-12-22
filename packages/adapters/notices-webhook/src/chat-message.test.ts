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

describe("the chat message of a notice", () => {
  it("names the stream, the ending, the commit and the cost of work in the trunk", () => {
    const text = chatMessageOf(merged);
    expect(text).toContain("shop/books");
    expect(text).toContain("in the trunk");
    expect(text).toContain("abcdef01");
    expect(text).not.toContain(merged.commit ?? "unset");
    expect(text).toContain("$1.23");
  });

  it("gives the reason and the detail of parked work, and no commit", () => {
    const text = chatMessageOf(parked);
    expect(text).toContain("parked");
    expect(text).toContain("needs_authorization");
    expect(text).toContain("The plan touches billing.");
    expect(text).not.toContain("Second line.");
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

  it("is at most two lines", () => {
    expect(chatMessageOf(merged).split("\n").length).toBeLessThanOrEqual(2);
    expect(chatMessageOf(parked).split("\n").length).toBeLessThanOrEqual(2);
  });
});
