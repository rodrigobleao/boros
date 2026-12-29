import { describe, expect, it } from "vitest";
import { MAX_PASSES_OVER_HIDDEN_TEXT, visibleTextOf } from "../visible.ts";

describe("the comments of the markup in the text of an issue", () => {
  it.each([
    ["a<!-- secret -->b", "ab"],
    ["a<!--\nsecret\n-->b", "ab"],
    ["a<!-- one -->b<!-- two -->c", "abc"],
    ["a<!-->b", "ab"],
    ["a<!--->b", "ab"],
    ["a<!-- secret", "a"],
    ["a<!-- one -->b<!-- secret\nto the end", "ab"],
  ])("are taken out of %j", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });
});

describe("the characters of the text of an issue that cannot be seen", () => {
  it.each([
    0x200b, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064,
    0x2066, 0x2067, 0x2068, 0x2069, 0xfeff, 0x00ad, 0x061c, 0x180e, 0xe0000, 0xe0001, 0xe0041, 0xe007f,
    0xfe00, 0xfe0f, 0x180b, 0xe0100, 0xe01ef,
  ])("are taken out, as U+%s is", (code) => {
    expect(visibleTextOf(`a${String.fromCodePoint(code)}b`)).toBe("ab");
  });

  it("are taken out wherever they are, and all of them", () => {
    expect(visibleTextOf("\u200Bone\u202Etwo\uFEFF\u{E0049}\u{E0047}")).toBe("onetwo");
  });

  it("are also the halves of a character that stand alone, so that no removal joins two into one", () => {
    expect(visibleTextOf("a\uD800b\uDC00c")).toBe("abc");
    expect(visibleTextOf("\uDB40&amp;\uDC41seen")).toBe("seen");
  });

  it("leave the two joiners inside a word, which carry meaning in some scripts", () => {
    const joined = "می\u200Cخواهم क्\u200Dष 👩\u200D💻";
    expect(visibleTextOf(`${joined}\u200B`)).toBe(joined);
  });

  it("leave the ordinary spaces and ends of line", () => {
    expect(visibleTextOf(" a\tb\nc\r\nd ")).toBe(" a\tb\nc\r\nd ");
  });
});

describe("the entities in the text of an issue", () => {
  it.each([
    ["a&amp;b", "ab"],
    ["a&nbsp;b", "ab"],
    ["a&#65;b", "ab"],
    ["a&#x200B;b", "ab"],
    ["a&#X41;b", "ab"],
  ])("are taken out of %j and never read", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });

  it("are not what only looks like the start of one", () => {
    expect(visibleTextOf("a & b; a&;b &#; &#x; &1;")).toBe("a & b; a&;b &#; &#x; &1;");
  });
});

const nestedEntities = (layers: number): string =>
  Array.from({ length: layers - 1 }).reduce<string>((inner) => `&a${inner}mp;`, "&amp;");

describe("the hidden text that taking out hidden text makes", () => {
  it.each([
    ["&am&amp;p;", ""],
    ["&a&am&amp;p;mp;", ""],
    ["!\u200B[secret](https://example.com/a.png)", ""],
    ["<!<!-- -->-- secret -->", ""],
    ['<b title="x" hid<!-- -->den>secret</b>after', "after"],
    ["<b hid\u200Bden>secret</b>after", "after"],
    ["<!&amp;-- secret -->after", "after"],
    ["!&amp;[secret](https://example.com/a.png)after", "after"],
  ])("is taken out too, of %j", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });

  it("is taken out through as many layers as there are passes, but the last", () => {
    expect(visibleTextOf(`seen${nestedEntities(MAX_PASSES_OVER_HIDDEN_TEXT - 1)}`)).toBe("seen");
  });

  it("leaves nothing of a text that uncovers hidden text in more layers than there are passes", () => {
    expect(visibleTextOf(`seen${nestedEntities(MAX_PASSES_OVER_HIDDEN_TEXT)}`)).toBe("");
    expect(visibleTextOf(`seen${nestedEntities(10_000)}`)).toBe("");
  });
});
