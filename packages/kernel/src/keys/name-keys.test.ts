import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { madeUpKey, realLookingKey, realLookingKeyOfKind } from "../testing/keys.ts";
import { kindsOfKeysInText, MAX_CHECKED_LINE_CHARS } from "./find-keys.ts";
import { BOROS_TOKEN_PREFIX, KEY_KINDS } from "./formats.ts";
import { withKeysNamed } from "./name-keys.ts";

const URL_SAFE = "Q7m-Z2r_K9vB4n";
const BASE32 = "QMZ2RK7WVBNH";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
const BEGIN = "-----BEGIN ";
const END = "-----END ";
const PRIVATE_KEY_END = "PRIVATE KEY-----";
const PRIVATE_KEY_BEGIN_LINE = `${BEGIN}RSA ${PRIVATE_KEY_END}`;
const PRIVATE_KEY_END_LINE = `${END}RSA ${PRIVATE_KEY_END}`;
const BODY_LINES = ["MIIEowIBAAKCAQEA7vQ2+k/9Lm".padEnd(64, "bXq4Rt8Wz1Yp0Cd"), "bXq4Rt8Wz1Yp0Cd==="];
const TOKEN = `${BOROS_TOKEN_PREFIX}${URL_SAFE.repeat(4).slice(0, 43)}`;
const MARK_OF_TOKEN = "[a key: boros token]";
const MARK_OF_BLOCK = "[a key: private key block]";
const MARK_OF_LINE_TOO_LONG = "[line too long to check]";

type PieceOfText = Readonly<{ text: string; named: string; secrets: readonly string[] }>;

const plainText = fc.string({ unit: fc.constantFrom(..."abc xyz.;=(){}"), maxLength: 20 });
const plainTextOfLines = fc.string({ unit: fc.constantFrom(..."abc xyz.;=(){}\n"), maxLength: 30 });
const separatorOfNoKeyCharacter = fc.constantFrom(" ", ", ", "\t", '"', " = ");
const separatorOfAnyKind = fc.constantFrom("", " ", "\n", "\r\n");
const bodyLine = fc.string({ unit: fc.constantFrom(...BASE64), minLength: 16, maxLength: 64 });

const privateKeyBlockWithBody: fc.Arbitrary<PieceOfText> = fc
  .tuple(realLookingKeyOfKind("private key block"), fc.array(bodyLine, { minLength: 1, maxLength: 3 }))
  .map(([{ key }, body]) => ({
    text: [key, ...body, `${END}${PRIVATE_KEY_END}`].join("\n"),
    named: MARK_OF_BLOCK,
    secrets: [key, ...body],
  }));

const pieceOfText: fc.Arbitrary<PieceOfText> = fc.oneof(
  plainText.map((text) => ({ text, named: text, secrets: [] })),
  realLookingKey.map(({ kind, key }) => ({ text: key, named: `[a key: ${kind}]`, secrets: [key] })),
  privateKeyBlockWithBody,
);

const textHoldingKeysApart = fc
  .array(fc.tuple(pieceOfText, separatorOfNoKeyCharacter), { minLength: 1, maxLength: 6 })
  .map((pieces) => ({
    text: pieces.map(([piece, separator]) => `${piece.text}${separator}`).join(""),
    named: pieces.map(([piece, separator]) => `${piece.named}${separator}`).join(""),
    secrets: pieces.flatMap(([piece]) => piece.secrets),
  }));

const textHoldingAnything = fc
  .array(
    fc.tuple(
      fc.oneof(
        plainTextOfLines,
        realLookingKey.map(({ key }) => key),
        madeUpKey.map(({ key }) => key),
        privateKeyBlockWithBody.map(({ text }) => text),
      ),
      separatorOfAnyKind,
    ),
    { minLength: 1, maxLength: 6 },
  )
  .map((pieces) => pieces.map(([piece, separator]) => `${piece}${separator}`).join(""));

const textHoldingNoKey = fc
  .array(
    fc.tuple(
      fc.oneof(
        plainTextOfLines,
        madeUpKey.map(({ key }) => key),
      ),
      fc.constantFrom(" ", "\n"),
    ),
    {
      maxLength: 6,
    },
  )
  .map((pieces) => pieces.map(([piece, separator]) => `${piece}${separator}`).join(""));

describe("a text with each key named by its kind", () => {
  it("holds no key, whatever keys the text held and wherever", async () => {
    await fc.assert(
      fc.property(textHoldingAnything, (text) => {
        expect(kindsOfKeysInText(withKeysNamed(text))).toEqual([]);
      }),
    );
  });

  it("names the kind where each key was, and holds the key nowhere", async () => {
    await fc.assert(
      fc.property(textHoldingKeysApart, ({ text, named, secrets }) => {
        const answer = withKeysNamed(text);
        expect(answer).toBe(named);
        for (const secret of secrets) expect(answer).not.toContain(secret);
      }),
    );
  });

  it.each(KEY_KINDS)("names a %s alone, at the start and at the end of a text", async (kind) => {
    await fc.assert(
      fc.property(realLookingKeyOfKind(kind), ({ key }) => {
        expect(withKeysNamed(key)).toBe(`[a key: ${kind}]`);
        expect(withKeysNamed(`${key} was printed`)).toBe(`[a key: ${kind}] was printed`);
        expect(withKeysNamed(`the run printed ${key}`)).toBe(`the run printed [a key: ${kind}]`);
      }),
    );
  });

  it("names two keys side by side, each by its own kind", () => {
    const awsKeyId = `AKIA${BASE32}${BASE32.slice(0, 4)}`;

    expect(withKeysNamed(`${TOKEN} ${awsKeyId}`)).toBe(`${MARK_OF_TOKEN} [a key: AWS access key id]`);
    expect(withKeysNamed(`${awsKeyId}${PRIVATE_KEY_BEGIN_LINE}`)).toBe(
      `[a key: AWS access key id]${MARK_OF_BLOCK}`,
    );
  });

  it("gives back a text with no key as it was, also one with values that say they are made up", async () => {
    await fc.assert(
      fc.property(textHoldingNoKey, (text) => {
        expect(withKeysNamed(text)).toBe(text);
      }),
    );
  });

  it("gives what it gave once when it is done twice", async () => {
    await fc.assert(
      fc.property(textHoldingAnything, (text) => {
        const once = withKeysNamed(text);
        expect(withKeysNamed(once)).toBe(once);
      }),
    );
  });
});

describe("a private key block with each key named by its kind", () => {
  it.each([
    [
      "the body and the end line go with the first line, and what is around stays",
      [
        "the file holds",
        `key = ${PRIVATE_KEY_BEGIN_LINE}`,
        ...BODY_LINES,
        `${PRIVATE_KEY_END_LINE} and more`,
        "after",
      ],
      ["the file holds", `key = ${MARK_OF_BLOCK} and more`, "after"],
    ],
    [
      "a body cut before its end line goes to the end of the text",
      ["before", PRIVATE_KEY_BEGIN_LINE, ...BODY_LINES],
      ["before", MARK_OF_BLOCK],
    ],
    [
      "an end line right after the first line goes with it, and a word after it stays",
      [PRIVATE_KEY_BEGIN_LINE, `${END}${PRIVATE_KEY_END}`, "after"],
      [MARK_OF_BLOCK, "after"],
    ],
    [
      "ordinary text after a first line that stands alone stays",
      [PRIVATE_KEY_BEGIN_LINE, "expected a body here, found the end of the file", ...BODY_LINES],
      [MARK_OF_BLOCK, "expected a body here, found the end of the file", ...BODY_LINES],
    ],
    [
      "an empty line after a first line ends the block",
      [PRIVATE_KEY_BEGIN_LINE, "", "after"],
      [MARK_OF_BLOCK, "", "after"],
    ],
    [
      "each of two blocks is named on its own",
      [
        PRIVATE_KEY_BEGIN_LINE,
        BODY_LINES[0],
        PRIVATE_KEY_END_LINE,
        "between",
        PRIVATE_KEY_BEGIN_LINE,
        BODY_LINES[1],
      ],
      [MARK_OF_BLOCK, "between", MARK_OF_BLOCK],
    ],
    [
      "a line that holds a key of another kind is no body, and the body and the end line after it go together",
      [`token ${TOKEN}`, ...BODY_LINES, PRIVATE_KEY_END_LINE],
      [`token ${MARK_OF_TOKEN}`, MARK_OF_BLOCK],
    ],
    [
      "a block that says it is made up stays, body and all",
      [`${BEGIN}EXAMPLE ${PRIVATE_KEY_END}`, ...BODY_LINES],
      [`${BEGIN}EXAMPLE ${PRIVATE_KEY_END}`, ...BODY_LINES],
    ],
  ])("%s", (_, lines, named) => {
    expect(withKeysNamed(lines.join("\n"))).toBe(named.join("\n"));
  });

  it("takes the body and the end line of lines that end in a carriage return", () => {
    const lines = ["before", PRIVATE_KEY_BEGIN_LINE, ...BODY_LINES, PRIVATE_KEY_END_LINE, "after"];

    expect(withKeysNamed(lines.join("\r\n"))).toBe(["before", MARK_OF_BLOCK, "after"].join("\r\n"));
  });
});

describe("a line too long to check, in a text with each key named by its kind", () => {
  it("is replaced whole by a mark that says so, and the other lines are named as usual", () => {
    const justOver = `${TOKEN} ${"a".repeat(MAX_CHECKED_LINE_CHARS - TOKEN.length)}`;
    const atTheLimit = justOver.slice(0, MAX_CHECKED_LINE_CHARS);
    const rest = atTheLimit.slice(TOKEN.length);

    expect(withKeysNamed([`first ${TOKEN}`, justOver, "last"].join("\n"))).toBe(
      [`first ${MARK_OF_TOKEN}`, MARK_OF_LINE_TOO_LONG, "last"].join("\n"),
    );
    expect(withKeysNamed(atTheLimit)).toBe(`${MARK_OF_TOKEN}${rest}`);
  });
});
