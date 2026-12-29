import { KEY_KINDS, kindsOfKeysInText } from "@boros/kernel";
import { madeUpKey, realLookingKey, realLookingKeyOfKind } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PRINTED_KEY } from "../../testing/printed-keys.ts";
import {
  dropPartOfKeyAtEnd,
  dropPartOfKeyAtStart,
  MAX_PART_OF_KEY_CHARS,
  replaceLinesThatHoldKeys,
} from "../lines-that-hold-keys.ts";

const LINE_END = fc.constantFrom("\n", "\r\n");
const TEXT_OF_PROGRAM = fc
  .array(fc.oneof(fc.string({ unit: "binary" }), fc.constantFrom("\n", "\r\n", "\r", "\t", "\u001b[31m")))
  .map((pieces) => pieces.join(""));

describe("a text that holds keys", () => {
  it.each(KEY_KINDS)("has a mark in place of the whole line that holds this: %s", async (kind) => {
    await fc.assert(
      fc.property(realLookingKeyOfKind(kind), LINE_END, ({ key }, end) => {
        const text = `before${end}the value is ${key} here${end}${end}after${end}`;
        const marked = `before${end}[a key: ${kind}]${end}${end}after${end}`;
        expect(replaceLinesThatHoldKeys(text)).toBe(marked);
      }),
    );
  });

  it("has a mark for each kind of key of a line, and one line for each line", async () => {
    await fc.assert(
      fc.property(realLookingKey, realLookingKey, (one, other) => {
        const line = `${one.key} ${other.key}`;
        const marks = kindsOfKeysInText(line).map((kind) => `[a key: ${kind}]`);
        expect(marks).toHaveLength(new Set([one.kind, other.kind]).size);
        expect(replaceLinesThatHoldKeys(`${line}\n${line}`)).toBe(`${marks.join(" ")}\n${marks.join(" ")}`);
      }),
    );
  });

  it("finds a key that a program printed in colour", () => {
    const styleStart = String.fromCharCode(27);
    for (const style of [
      `${styleStart}[32m`,
      `${styleStart}[1;39m`,
      `${styleStart}[m`,
      `${styleStart}[1m${styleStart}[32m`,
    ]) {
      const line = `token: ${style}${PRINTED_KEY}${styleStart}[0m`;
      expect(replaceLinesThatHoldKeys(`a\n${line}\nb`)).toBe("a\n[a key: GitHub token]\nb");
    }
  });

  it("loses only the first line of a block that holds a private key: the lines after it have no known format", () => {
    const first = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
    const text = `${first}\nQ7mZ2rK9\nthe end`;
    expect(replaceLinesThatHoldKeys(text)).toBe("[a key: private key block]\nQ7mZ2rK9\nthe end");
  });
});

describe("a text that holds no key", () => {
  it("is not changed at all, not even its line ends", async () => {
    await fc.assert(
      fc.property(TEXT_OF_PROGRAM, (text) => {
        fc.pre(kindsOfKeysInText(text).length === 0);
        expect(replaceLinesThatHoldKeys(text)).toBe(text);
      }),
    );
  });

  it("is not changed by a value that says that it is made up", async () => {
    await fc.assert(
      fc.property(madeUpKey, ({ key }) => {
        const text = `token: ${key}\r\nthe end\n`;
        expect(replaceLinesThatHoldKeys(text)).toBe(text);
      }),
    );
  });
});

describe("a text that was cut before its lines were read", () => {
  const cutKey = realLookingKey
    .filter(({ kind }) => kind !== "private key block")
    .chain(({ key }) =>
      fc.record({ key: fc.constant(key), at: fc.integer({ min: 1, max: key.length - 1 }) }),
    );

  it("keeps nothing of a key that its start or its end cut in two", async () => {
    await fc.assert(
      fc.property(cutKey, ({ key, at }) => {
        const lastWord = key
          .slice(at)
          .split(/[^\w-]/)
          .at(-1);
        const firstWord = key
          .slice(0, at)
          .split(/[^\w-]/)
          .at(0);
        expect(dropPartOfKeyAtStart(`${lastWord} went on\nlast`)).toBe(" went on\nlast");
        expect(dropPartOfKeyAtEnd(`first\nwent on ${firstWord}`)).toBe("first\nwent on ");
      }),
    );
  });

  it("loses no more than the longest part of a key, and nothing from its other side", () => {
    const longest = "x".repeat(MAX_PART_OF_KEY_CHARS);
    expect(dropPartOfKeyAtStart(`${longest}yz end`)).toBe("yz end");
    expect(dropPartOfKeyAtEnd(`start yz${longest}`)).toBe("start yz");
    expect(dropPartOfKeyAtStart(". the end")).toBe(". the end");
    expect(dropPartOfKeyAtEnd("the start .")).toBe("the start .");
  });
});
