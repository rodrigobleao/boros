import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { madeUpKey, realLookingKey, realLookingKeyOfKind } from "../testing/keys.ts";
import { plainLineText } from "../testing/patches.ts";
import { findKeysInAddedLines, MAX_CHECKED_LINE_CHARS, replaceKeysInTextWithKinds } from "./find-keys.ts";
import { BOROS_TOKEN_PREFIX, KEY_KINDS } from "./formats.ts";

const BOROS_TOKEN = `${BOROS_TOKEN_PREFIX}Q7m-Z2r_K9vB4nQ7m-Z2r_K9vB4nQ7m-Z2r_K9vB4nQ`;
const NPM_TOKEN = `npm_${"Q7mZ2rK9vB4n".repeat(3)}`;
const AWS_KEY_ID = `AKIA${"QMZ2".repeat(4)}`;
const MARK_OF_LONG_LINE = "[a key: line too long to check]";
const MARK = /\[a key: ([^\]]+)\]/g;

const lineEnd = fc.constantFrom("\n", "\r\n");
const charThatEndsAKey = fc.constantFrom(..." \n\t\"'=:;,.()/é");
const surroundings = fc
  .tuple(fc.string({ unit: "grapheme" }), charThatEndsAKey, charThatEndsAKey, fc.string({ unit: "grapheme" }))
  .map(([before, justBefore, justAfter, after]) => ({
    before: `${before}${justBefore}`,
    after: `${justAfter}${after}`,
  }));

const plainText = fc
  .array(fc.tuple(plainLineText, lineEnd), { maxLength: 6 })
  .map((lines) => lines.map(([{ text }, end]) => `${text}${end}`).join(""));

const lineTooLongToCheck = fc
  .tuple(realLookingKey, fc.integer({ min: 1, max: 200 }))
  .map(([{ key }, over]) => `${key} `.padEnd(MAX_CHECKED_LINE_CHARS + over, "a"));

const lineOfSeveralValues = fc
  .array(
    fc.oneof(
      realLookingKey.map(({ key }) => key),
      madeUpKey.map(({ key }) => key),
      plainLineText.map(({ text }) => text),
    ),
    { maxLength: 4 },
  )
  .chain((values) => fc.constantFrom(" ", "-", "").map((between) => values.join(between)));

describe("the text whose keys are replaced by the names of their kinds", () => {
  it.each(KEY_KINDS)("holds the kind and not the key, for a %s in any surrounding text", async (kind) => {
    await fc.assert(
      fc.property(surroundings, realLookingKeyOfKind(kind), ({ before, after }, { key }) => {
        const replaced = replaceKeysInTextWithKinds(`${before}${key}${after}`);

        expect(replaced).not.toContain(key);
        expect(replaced).toBe(`${before}[a key: ${kind}]${after}`);
      }),
    );
  });

  it("holds a made-up key as it was", async () => {
    await fc.assert(
      fc.property(surroundings, madeUpKey, ({ before, after }, { key }) => {
        const text = `${before}${key}${after}`;
        expect(replaceKeysInTextWithKinds(text)).toBe(text);
      }),
    );
  });

  it("is the same text, line ends included, when it holds no key", async () => {
    await fc.assert(
      fc.property(fc.oneof(plainText, fc.string({ unit: "binary" })), (text) => {
        expect(replaceKeysInTextWithKinds(text)).toBe(text);
      }),
    );
  });

  it("holds a mark in place of a line over the limit, and the lines around it as they were", async () => {
    await fc.assert(
      fc.property(plainText, lineTooLongToCheck, lineEnd, plainText, (before, long, end, after) => {
        expect(replaceKeysInTextWithKinds(`${before}${long}${end}${after}`)).toBe(
          `${before}${MARK_OF_LONG_LINE}${end}${after}`,
        );
        expect(replaceKeysInTextWithKinds(`${before}${long}`)).toBe(`${before}${MARK_OF_LONG_LINE}`);
      }),
    );
  });

  it("names on each line the kinds that the check of a candidate finds there", async () => {
    await fc.assert(
      fc.property(fc.array(fc.oneof(lineOfSeveralValues, lineTooLongToCheck), { maxLength: 5 }), (lines) => {
        const replacedLines = replaceKeysInTextWithKinds(lines.join("\n")).split("\n");

        lines.forEach((text, index) => {
          const added = { file: { kind: "named", path: "a.log" }, line: 1, text } as const;
          const kindsNamed = [...(replacedLines[index] ?? "").matchAll(MARK)].map(([, kind]) => kind);
          expect(new Set(kindsNamed)).toEqual(new Set(findKeysInAddedLines([added]).map(({ kind }) => kind)));
        });
      }),
    );
  });

  it("searches a line one below the limit and one at it, and not one over it", () => {
    const lineOfLength = (chars: number) => `${BOROS_TOKEN} `.padEnd(chars, "a");
    const searched = (chars: number) => `[a key: boros token] ${"a".repeat(chars - BOROS_TOKEN.length - 1)}`;

    for (const chars of [MAX_CHECKED_LINE_CHARS - 1, MAX_CHECKED_LINE_CHARS])
      expect(replaceKeysInTextWithKinds(lineOfLength(chars))).toBe(searched(chars));
    expect(replaceKeysInTextWithKinds(lineOfLength(MAX_CHECKED_LINE_CHARS + 1))).toBe(MARK_OF_LONG_LINE);
  });

  it("names every key of a line in its place, in whatever order their kinds come", () => {
    expect(
      replaceKeysInTextWithKinds(`a ${BOROS_TOKEN} b ${NPM_TOKEN} c ${BOROS_TOKEN} d ${AWS_KEY_ID}`),
    ).toBe("a [a key: boros token] b [a key: npm token] c [a key: boros token] d [a key: AWS access key id]");
  });

  it("names both kinds and holds neither key when one key sits inside another", () => {
    expect(replaceKeysInTextWithKinds(`a -----BEGIN ${AWS_KEY_ID} PRIVATE KEY----- b`)).toBe(
      "a [a key: private key block][a key: AWS access key id] b",
    );
  });
});
