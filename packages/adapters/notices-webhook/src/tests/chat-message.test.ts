import { type Notice, NoticeSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { chatMessageOf } from "../chat-message.ts";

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

  it("is two lines for parked work: the stream and the cost, then the reason and the words of boros for it", () => {
    expect(chatMessageOf(parked)).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: needs_authorization: the change is riskier than its request lets in, and nobody let it in. Notice effect-1.",
    );
  });

  it("writes no part of what a gate printed, whatever the detail of the notice holds", () => {
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const printed = ["/home/ana/shop/src/pay.test.ts:12", `Unauthorized: ${key}`, "<!channel>"];
    const detail = `The gate tests failed. It reported: ${printed.join("\n")}`;
    const reason = "attempts_exhausted";
    const text = chatMessageOf(NoticeSchema.parse({ ...base, ending: "parked", reason, detail }));
    for (const part of [...printed, key, "ghp", "a1B2", "/home", "pay.test.ts", "Unauthorized", "<"]) {
      expect(text).not.toContain(part);
    }
    expect(text).toBe(
      "Stream shop/books is parked. Cost: $1.23.\nReason: attempts_exhausted: the work on one of its steps failed as many times as it may. Notice effect-1.",
    );
  });

  it("says of parked work that names no reason that the reason is unknown, and no more", () => {
    expect(chatMessageOf(NoticeSchema.parse({ ...base, ending: "parked", detail: "1 failed" }))).toBe(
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

  it("gives the reason of parked work, and no commit", () => {
    const text = chatMessageOf(parked);
    expect(text).toContain("parked");
    expect(text).toContain("needs_authorization");
    expect(text).not.toContain(" as ");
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
