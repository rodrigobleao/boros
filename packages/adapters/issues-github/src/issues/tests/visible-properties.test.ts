import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { visibleTextOf } from "../visible.ts";

type Piece = { readonly written: string; readonly seen: string };

const SECRET = "SECRET";

const PICTURE = "Picture";

const DEFINITION_OF_THE_PICTURE = `[${PICTURE}]: https://example.com/picture.png\n\n`;

const INVISIBLE_BUT_THE_JOINERS = /(?!\u200C|\u200D)[\p{Cf}\p{Variation_Selector}\u{E0000}-\u{E007F}]/u;

const MAY_START_HIDDEN_TEXT = /[<&!]/;

const ENTITY = /&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[xX][0-9A-Fa-f]+);/;

const TAG_WITH_AN_ATTRIBUTE = /<\/?[A-Za-z][A-Za-z0-9-]*[\t\n\f\r /]+[^\t\n\f\r />]/;

const VISIBLE_WORDS = fc.constantFrom(
  "apple",
  "pear ",
  " ",
  "\n",
  "\r\n",
  "\t",
  "# Heading\n",
  "- item\n",
  "> quoted\n",
  "**bold**",
  "_slanted_",
  "`code`",
  "[a link](https://example.com/a)",
  "<b>",
  "</b>",
  "<br />",
  "<b >",
  "Vec<T>",
  "Map<K, V>",
  "<https://example.com/a>",
  "a < b",
  "x > y",
  "& ",
  "Hi! ",
  ";",
  "é",
  "😀",
  "می\u200Cخواهم",
  "क्\u200Dष",
  "👩\u200D💻",
);

const VISIBLE_STRINGS = fc
  .string({ unit: "grapheme" })
  .filter((text) => !MAY_START_HIDDEN_TEXT.test(text) && !INVISIBLE_BUT_THE_JOINERS.test(text));

const VISIBLE = fc.oneof(VISIBLE_WORDS, VISIBLE_STRINGS);

const UNFINISHED_TAGS = fc.constantFrom("a <b title=x < ", "x <i <b>", "see <div title=x < ");

const VISIBLE_TEXTS = fc
  .array(fc.oneof(VISIBLE, UNFINISHED_TAGS), { maxLength: 30 })
  .map((pieces) => pieces.join(""));

const hidden = (...written: string[]): fc.Arbitrary<Piece> =>
  fc.constantFrom(...written).map((text) => ({ written: text, seen: "" }));

const COMMENTS = hidden(`<!-- ${SECRET} -->`, `<!--${SECRET}\n-->`, "<!-->", "<!--->");

const INVISIBLE_CODE_POINTS = fc.oneof(
  fc.constantFrom(0x200b, 0xfeff, 0x00ad, 0x200e, 0x200f),
  fc.integer({ min: 0x202a, max: 0x202e }),
  fc.integer({ min: 0x2060, max: 0x2064 }),
  fc.integer({ min: 0x2066, max: 0x2069 }),
  fc.integer({ min: 0xe0000, max: 0xe007f }),
  fc.integer({ min: 0xfe00, max: 0xfe0f }),
  fc.integer({ min: 0xe0100, max: 0xe01ef }),
);

const INVISIBLE = INVISIBLE_CODE_POINTS.map((code) => ({ written: String.fromCodePoint(code), seen: "" }));

const IMAGES = hidden(
  `![${SECRET}](https://example.com/a.png)`,
  `![${SECRET} [${SECRET}]](https://example.com/a.png "${SECRET}")`,
  `![${SECRET}][logo]`,
  `![${SECRET}](https://example.com/a.png\n"${SECRET}")`,
  `![a [b [${SECRET}]]](https://example.com/a.png)`,
);

const SHORTCUT_IMAGE = fc.constant({ written: `![${PICTURE}] `, seen: " " });

const HIDDEN_ELEMENTS = hidden(
  `<span hidden>${SECRET}</span>`,
  `<div style="display: none">${SECRET}<div>${SECRET}</div></div>`,
  `<p style='visibility:hidden' title="${SECRET}">${SECRET}</p>`,
  `<img hidden alt="${SECRET}">`,
  `<span title="x"hidden>${SECRET}</span>`,
  `<p hidden title='</p>'>${SECRET}</p>`,
);

const ATTRIBUTES = fc.constantFrom(
  { written: `<a href="https://example.com" title="${SECRET}">`, seen: "<a>" },
  { written: `<abbr data-note='${SECRET}' aria-label=${SECRET}>`, seen: "<abbr>" },
  { written: `<img alt="${SECRET}" src="https://example.com/a.png" />`, seen: "<img>" },
  { written: `</b title="${SECRET}">`, seen: "</b>" },
  { written: `<b title="x"alt="${SECRET}">`, seen: "<b>" },
  { written: `<b/title="${SECRET}">`, seen: "<b>" },
  { written: `<b title=a"${SECRET}>`, seen: "<b>" },
);

const ENTITIES = hidden("&amp;", "&nbsp;", "&#65;", "&#x1F600;", "&#X200B;");

const HIDDEN_TO_THE_END = fc.constantFrom(
  { written: `<!-- ${SECRET}`, seen: "" },
  { written: `<details hidden>${SECRET}`, seen: "" },
  { written: `\n<div title="${SECRET}`, seen: "\n" },
);

const SEEN = VISIBLE.map((text) => ({ written: text, seen: text }));

const MIXED = fc.tuple(
  fc.array(
    fc.oneof(SEEN, COMMENTS, INVISIBLE, IMAGES, SHORTCUT_IMAGE, HIDDEN_ELEMENTS, ATTRIBUTES, ENTITIES),
    {
      maxLength: 30,
    },
  ),
  fc.option(HIDDEN_TO_THE_END),
);

const writtenOf = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.written).join("");

const seenOf = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.seen).join("");

describe("the text of an issue as its page shows it", () => {
  it("holds none of the hidden text that was mixed into it, and all that was seen", async () => {
    await fc.assert(
      fc.property(MIXED, ([pieces, end]) => {
        const all = end === null ? pieces : [...pieces, end];
        const shown = visibleTextOf(`${DEFINITION_OF_THE_PICTURE}${writtenOf(all)}`);

        expect(shown).toBe(`${DEFINITION_OF_THE_PICTURE}${seenOf(all)}`);
        expect(shown).not.toContain(SECRET);
        expect(shown).not.toContain("<!--");
        expect(shown).not.toMatch(INVISIBLE_BUT_THE_JOINERS);
        expect(shown).not.toMatch(ENTITY);
        expect(shown).not.toMatch(TAG_WITH_AN_ATTRIBUTE);
      }),
    );
  });

  it("is the text itself, character for character, when nothing in it is hidden", async () => {
    await fc.assert(
      fc.property(VISIBLE_TEXTS, (text) => {
        expect(visibleTextOf(text)).toBe(text);
      }),
    );
  });
});
