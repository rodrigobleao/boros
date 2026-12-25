import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { realLookingKey } from "../testing/keys.ts";
import { cutTextBeforeSplitKey, endOfTextAfterSplitKey } from "./cut-keys.ts";
import { MAX_CHECKED_LINE_CHARS } from "./find-keys.ts";

const TOKEN = ["gh", "p_", "Q7w".repeat(12)].join("");
const MADE_UP_TOKEN = ["gh", "p_", "example", "Q".repeat(29)].join("");
const KEY_LABEL = "PRIVATE KEY-----";
const BEGIN_LINE = `-----BEGIN RSA ${KEY_LABEL}`;
const END_LINE = `-----END RSA ${KEY_LABEL}`;
const BODY_LINE = "MIIEowIBAAKCAQEA7vQ2+k/9Lm".padEnd(64, "bXq4Rt8Wz1Yp0Cd");
const BLOCK = [BEGIN_LINE, BODY_LINE, BODY_LINE, END_LINE].join("\n");

function cutInside(before: string, piece: string, after: string, into: number): string {
  return cutTextBeforeSplitKey(`${before}${piece}${after}`, before.length + into);
}

describe("a text cut leaving no piece of a key", () => {
  it.each([
    ["is the whole text when it is shorter", "expected 2, got 3", 100, "expected 2, got 3"],
    ["is cut where it is asked inside a word that is no key", "expected 2, got 3", 4, "expe"],
    ["is cut before a key that the cut falls inside", `the token ${TOKEN} was printed`, 20, "the token "],
    [
      "keeps a key whole that the cut falls right after",
      `the token ${TOKEN} was printed`,
      50,
      `the token ${TOKEN}`,
    ],
    ["keeps a key whole that the cut falls right before", `the token ${TOKEN} was printed`, 10, "the token "],
    [
      "is cut inside a made-up value",
      `the token ${MADE_UP_TOKEN} here`,
      20,
      `the token ${MADE_UP_TOKEN.slice(0, 10)}`,
    ],
    ["is cut before a block that the cut falls inside", `before\n${BLOCK}\nafter`, 50, "before\n"],
    ["is cut before a block whose first line the cut falls inside", `before\n${BLOCK}`, 15, "before\n"],
    [
      "keeps a block whole that the cut falls right after",
      `before\n${BLOCK}\nafter`,
      7 + BLOCK.length,
      `before\n${BLOCK}`,
    ],
    ["is cut where it is asked before a block", `expected 2, got 3\n${BLOCK}`, 8, "expected"],
    ["is cut before a body whose first line is not in the text", `${BODY_LINE}\n${END_LINE}\nafter`, 70, ""],
  ])("%s", (_, text, maxChars, cut) => {
    expect(cutTextBeforeSplitKey(text, maxChars)).toBe(cut);
  });

  it("is cut before a key as long as a line that is checked, and inside a longer run, which is no key", () => {
    const atTheLimit = ["gl", "pat-", "Q7w".repeat(MAX_CHECKED_LINE_CHARS)]
      .join("")
      .slice(0, MAX_CHECKED_LINE_CHARS);
    const tooLong = `${atTheLimit}Q`;

    expect(cutInside("say ", atTheLimit, " end", 10)).toBe("say ");
    expect(cutInside("say ", tooLong, " end", 10)).toBe(`say ${tooLong.slice(0, 10)}`);
  });

  it("is the start of the text, never longer than asked, holding no piece of a key it split", async () => {
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }),
        realLookingKey,
        fc.string({ maxLength: 20 }),
        fc.nat(),
        (before, { key }, after, into) => {
          const separatedBefore = `${before} `;
          const text = `${separatedBefore}${key} ${after}`;
          const maxChars = into % (text.length + 1);
          const cut = cutTextBeforeSplitKey(text, maxChars);
          expect(text.startsWith(cut)).toBe(true);
          expect(cut.length).toBeLessThanOrEqual(maxChars);
          const keyStart = separatedBefore.length;
          const splitsTheKey = maxChars > keyStart && maxChars < keyStart + key.length;
          if (splitsTheKey) expect(cut.length).toBeLessThanOrEqual(keyStart);
        },
      ),
    );
  });
});

describe("the end of a text cut leaving no piece of a key", () => {
  it.each([
    ["is the whole text when it is shorter", "expected 2, got 3", 100, "expected 2, got 3"],
    ["is the whole text when it fits", "expected 2, got 3", 17, "expected 2, got 3"],
    ["is cut where it is asked inside a word that is no key", "expected 2, got 3", 4, "ot 3"],
    ["starts after a key that the cut falls inside", `the token ${TOKEN} was printed`, 30, " was printed"],
    [
      "keeps a key whole that the cut falls right before",
      `the token ${TOKEN} was printed`,
      52,
      `${TOKEN} was printed`,
    ],
    [
      "keeps a key whole that the cut falls right after",
      `the token ${TOKEN} was printed`,
      12,
      " was printed",
    ],
    [
      "is cut inside a made-up value",
      `here ${MADE_UP_TOKEN} was printed`,
      22,
      `${MADE_UP_TOKEN.slice(-10)} was printed`,
    ],
    ["starts after a block that the cut falls inside", `before\n${BLOCK}\nafter`, 50, "\nafter"],
    [
      "keeps a block whole that the cut falls right before",
      `before\n${BLOCK}\nafter`,
      BLOCK.length + 6,
      `${BLOCK}\nafter`,
    ],
    [
      "keeps a block whole after a block that the cut falls inside",
      `${BLOCK}\n${BLOCK}`,
      BLOCK.length + 3,
      `\n${BLOCK}`,
    ],
    [
      "starts after a body whose first line is not in the text",
      `${BODY_LINE}\n${END_LINE}\nafter`,
      70,
      "\nafter",
    ],
  ])("%s", (_, text, maxChars, end) => {
    expect(endOfTextAfterSplitKey(text, maxChars)).toBe(end);
  });

  it("starts after a key as long as a line that is checked, and inside a longer run, which is no key", () => {
    const atTheLimit = ["gl", "pat-", "Q7w".repeat(MAX_CHECKED_LINE_CHARS)]
      .join("")
      .slice(0, MAX_CHECKED_LINE_CHARS);
    const tooLong = `${atTheLimit}Q`;

    expect(endOfTextAfterSplitKey(`say ${atTheLimit} end`, 14)).toBe(" end");
    expect(endOfTextAfterSplitKey(`say ${tooLong} end`, 14)).toBe(`${tooLong.slice(-10)} end`);
  });
});
