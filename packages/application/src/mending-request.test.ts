import {
  CommitIdSchema,
  type Finding,
  ID_MAX_CHARS,
  IntentSchema,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_INTENT_CHARS } from "./interview-answer.ts";
import { evidenceOfDefects, intentToMendDefects, nameOfMendingStream } from "./mending-request.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DIGEST = "abcdef0123456789";
const PRICE: Finding = {
  path: "src/price.ts",
  line: 12,
  problem: "A price of zero is refused.",
  evidence: "priceOf(0) throws.\nThe request says that a book may be free.",
};
const MAPS: Finding = { path: "src/maps.ts", problem: "The maps are never listed.", evidence: "No route." };

const defectsWith = (findings: readonly Finding[], stream = "books") =>
  ({
    stream: StreamIdSchema.parse(stream),
    commit: CommitIdSchema.parse(COMMIT),
    tier: "T3",
    readBy: { runtime: "claude" },
    findings,
  }) as const;

describe("the request to mend the defects of a change in the trunk", () => {
  it("says the stream, the commit, each defect with what shows it, and what must be true when it is done", () => {
    expect(intentToMendDefects(defectsWith([PRICE, MAPS]))).toBe(
      [
        "Mend the defects that the change of the stream books left in the trunk.",
        "",
        `That change entered the trunk as the commit ${COMMIT}. A reading of it after that found 2 defects:`,
        "",
        "1. src/price.ts:12: A price of zero is refused. What shows it: priceOf(0) throws. The request says that a book may be free.",
        "2. src/maps.ts: The maps are never listed. What shows it: No route.",
        "",
        "The trunk may have moved since. Each of these defects that still holds is gone when this is done, and a test that fails without the mending holds it. Change nothing else.",
      ].join("\n"),
    );
  });

  it("names every defect and keeps a short one and its last sentence whole when they are as many and as long as they may be", () => {
    const longest: Finding = {
      path: "p".repeat(MAX_FINDING_PATH_CHARS),
      problem: "w".repeat(MAX_FINDING_CHARS),
      evidence: "e".repeat(MAX_FINDING_CHARS),
    };
    const many = [PRICE, ...Array.from({ length: MAX_FINDINGS - 1 }, () => longest)];
    const intent = intentToMendDefects(defectsWith(many, "s".repeat(ID_MAX_CHARS)));

    expect(IntentSchema.parse(intent)).toBe(intent);
    expect(MAX_INTENT_CHARS - intent.length).toBeLessThan(MAX_FINDINGS);
    const lines = intent.split("\n");
    expect(lines.filter((line) => /^[0-9]+\. /.test(line)).map((line) => line.split(".", 1)[0])).toEqual(
      many.map((_, index) => `${index + 1}`),
    );
    expect(lines.filter((line) => line.endsWith(" [cut]"))).toHaveLength(MAX_FINDINGS - 1);
    expect(intent).toContain(
      "1. src/price.ts:12: A price of zero is refused. What shows it: priceOf(0) throws.",
    );
    expect(intent.endsWith("holds it. Change nothing else.")).toBe(true);
  });

  it("holds no key that the reader quoted, in none of its parts", () => {
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const quoting = { path: `src/${key}`, problem: `It holds ${key}.`, evidence: `See ${key}.` };
    const intent = intentToMendDefects(defectsWith([quoting, MAPS]));
    const withheld =
      "This text holds a key (GitHub token), so it is not shown here. The log of boros has it.";
    expect(intent).not.toContain(key);
    expect(intent).toContain(`1. ${withheld}: ${withheld} What shows it: ${withheld}\n2. src/maps.ts: `);
  });

  it("rests on one fact, which names the stream that was read", () => {
    expect(evidenceOfDefects(defectsWith([PRICE]))).toEqual([
      `second reading: books » found 1 defect in the trunk at ${COMMIT}`,
    ]);
  });
});

describe("the name of the stream that mends defects", () => {
  it("starts as every stream that boros opens for itself, and says which stream was read", () => {
    expect(nameOfMendingStream(StreamIdSchema.parse("Sell_books"), DIGEST)).toBe(
      "improve-mend-sell-books-abcdef0123",
    );
  });

  it("is an id also for the longest name of a stream, and tells two that start alike apart by the digest", () => {
    const longest = StreamIdSchema.parse("s".repeat(ID_MAX_CHARS));
    const name = nameOfMendingStream(longest, DIGEST);
    expect(name).toHaveLength(ID_MAX_CHARS);
    expect(nameOfMendingStream(longest, "9876543210")).not.toBe(name);
  });
});
