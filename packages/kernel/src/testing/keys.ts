import * as fc from "fast-check";
import { isMadeUpValue } from "../keys/find-keys.ts";
import { KEY_KINDS, type KeyKind, MADE_UP_WORDS } from "../keys/formats.ts";

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = UPPER.toLowerCase();
const DIGITS = "0123456789";
const BASE62 = `${UPPER}${LOWER}${DIGITS}`;
const BASE64URL = `${BASE62}_-`;
const BASE32_UPPER = `${UPPER}234567`;
const LABEL_CHARS = `${UPPER}${DIGITS}`;
const LONGEST_OPEN_PART = 60;

type Part = fc.Arbitrary<string>;
type SecretPart = (alphabet: string, minLength: number, maxLength?: number) => Part;

export type GeneratedKey = Readonly<{ kind: KeyKind; key: string }>;

function charsFrom(alphabet: string, minLength: number, maxLength = minLength): Part {
  return fc.string({ unit: fc.constantFrom(...alphabet), minLength, maxLength });
}

function joined(...parts: Part[]): Part {
  return fc.tuple(...parts).map((texts) => texts.join(""));
}

function oneOf(...texts: string[]): Part {
  return fc.constantFrom(...texts);
}

function shapeOfEachKind(secret: SecretPart): Record<KeyKind, Part> {
  const separator = "-";
  return {
    "GitHub token": joined(oneOf("ghp", "gho", "ghu", "ghs", "ghr"), oneOf("_"), secret(BASE62, 36)),
    "GitHub fine-grained token": joined(
      oneOf("github_pat_"),
      secret(BASE62, 22),
      oneOf("_"),
      secret(BASE62, 59),
    ),
    "GitLab token": joined(oneOf("glpat-"), secret(BASE64URL, 20, LONGEST_OPEN_PART)),
    "Slack token": joined(
      oneOf("xoxa", "xoxb", "xoxe", "xoxo", "xoxp", "xoxr", "xoxs"),
      oneOf(separator),
      charsFrom(DIGITS, 10, 13),
      oneOf(separator),
      secret(`${BASE62}-`, 10, LONGEST_OPEN_PART),
    ),
    "AWS access key id": joined(oneOf("AKIA", "ASIA"), secret(BASE32_UPPER, 16)),
    "Anthropic key": joined(
      oneOf("sk-ant-api", "sk-ant-admin"),
      charsFrom(DIGITS, 2),
      oneOf(separator),
      secret(BASE64URL, 93),
      oneOf("AA"),
    ),
    "OpenAI key": joined(
      oneOf("sk-", "sk-proj-", "sk-svcacct-", "sk-admin-"),
      secret(BASE64URL, 20, LONGEST_OPEN_PART),
      oneOf("T3BlbkFJ"),
      secret(BASE64URL, 20, LONGEST_OPEN_PART),
    ),
    "Google API key": joined(oneOf("AIza"), secret(BASE64URL, 35)),
    "Stripe secret key": joined(oneOf("sk_live_", "rk_live_"), secret(BASE62, 24, LONGEST_OPEN_PART)),
    "npm token": joined(oneOf("npm_"), secret(BASE62, 36)),
    "private key block": joined(oneOf("-----BEGIN "), secret(LABEL_CHARS, 2, 10), oneOf(" PRIVATE KEY-----")),
    "boros token": joined(oneOf("boros_"), secret(BASE64URL, 43)),
  };
}

function wordWrittenIn(alphabet: string, word: string): string {
  const cased = alphabet.includes("a") ? word : word.toUpperCase();
  return [...cased].filter((char) => alphabet.includes(char)).join("");
}

function secretHoldingWord(word: string): SecretPart {
  return (alphabet, minLength, maxLength = minLength) => {
    const written = wordWrittenIn(alphabet, word);
    return charsFrom(
      alphabet,
      Math.max(minLength, written.length),
      Math.max(maxLength, written.length),
    ).chain((filler) =>
      fc
        .nat({ max: filler.length - written.length })
        .map((at) => `${filler.slice(0, at)}${written}${filler.slice(at + written.length)}`),
    );
  };
}

const realShapes = shapeOfEachKind(charsFrom);

export function realLookingKeyOfKind(kind: KeyKind): fc.Arbitrary<GeneratedKey> {
  return realShapes[kind].filter((key) => !isMadeUpValue(key)).map((key) => ({ kind, key }));
}

export const realLookingKey: fc.Arbitrary<GeneratedKey> = fc
  .constantFrom(...KEY_KINDS)
  .chain(realLookingKeyOfKind);

export const madeUpKey: fc.Arbitrary<GeneratedKey> = fc
  .tuple(fc.constantFrom(...KEY_KINDS), fc.constantFrom(...MADE_UP_WORDS))
  .chain(([kind, word]) => shapeOfEachKind(secretHoldingWord(word))[kind].map((key) => ({ kind, key })));
