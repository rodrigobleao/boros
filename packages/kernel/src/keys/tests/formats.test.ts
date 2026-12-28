import { describe, expect, it } from "vitest";
import { kindsOfKeysInText } from "../find-keys.ts";
import { BOROS_TOKEN_PREFIX, KEY_KINDS, type KeyKind, PATTERN_OF_KEY_KIND } from "../formats.ts";

const MIXED = "Q7mZ2rK9vB4nW8";
const URL_SAFE = "Q7m-Z2r_K9vB4n";
const BASE32 = "QMZ2RK7WVBNH";
const DIGITS = "4815162342";
const BEGIN = "-----BEGIN ";
const PRIVATE_KEY_END = "PRIVATE KEY-----";

function filler(chars: number, pattern = MIXED): string {
  return pattern.repeat(Math.ceil(chars / pattern.length)).slice(0, chars);
}

const FIXTURE_LINES_OF_KIND: Record<KeyKind, readonly string[]> = {
  "GitHub token": ["ghp", "gho", "ghu", "ghs", "ghr"].map(
    (prefix) => `const token = "${prefix}_${filler(36)}";`,
  ),
  "GitHub fine-grained token": [`GITHUB_TOKEN=github_pat_${filler(22)}_${filler(59)}`],
  "GitLab token": [
    `token: glpat-${filler(20, URL_SAFE)}`,
    `token: glpat-${filler(27, URL_SAFE)}.01.${filler(9)}`,
  ],
  "Slack token": [
    ..."abeoprs".split("").map((letter) => `SLACK_TOKEN=xox${letter}-${filler(10, DIGITS)}-${filler(10)}`),
    `"xoxb-${filler(13, DIGITS)}-${filler(13, DIGITS)}-${filler(24)}"`,
  ],
  "AWS access key id": [`aws_access_key_id = AKIA${filler(16, BASE32)}`, `"ASIA${filler(16, BASE32)}"`],
  "Anthropic key": [
    `ANTHROPIC_API_KEY=sk-ant-api03-${filler(93, URL_SAFE)}AA`,
    `key: 'sk-ant-admin01-${filler(93, URL_SAFE)}AA'`,
  ],
  "OpenAI key": ["", "proj-", "svcacct-", "admin-"].map(
    (prefix) => `OPENAI_API_KEY=sk-${prefix}${filler(20, URL_SAFE)}T3BlbkFJ${filler(20, URL_SAFE)}`,
  ),
  "Google API key": [`const key = "AIza${filler(35, URL_SAFE)}";`],
  "Stripe secret key": [`STRIPE_KEY=sk_live_${filler(24)}`, `STRIPE_KEY=rk_live_${filler(24)}`],
  "npm token": [`//registry.npmjs.org/:_authToken=npm_${filler(36)}`],
  "private key block": ["", "RSA ", "OPENSSH ", "ENCRYPTED ", "EC "].map(
    (label) => `${BEGIN}${label}${PRIVATE_KEY_END}`,
  ),
  "boros token": [`Authorization: Bearer ${BOROS_TOKEN_PREFIX}${filler(43, URL_SAFE)}`],
};

const NEAR_MISSES: readonly (readonly [string, string])[] = [
  ["a GitHub token one character short", `ghp_${filler(35)}`],
  ["a GitHub token one character long", `ghp_${filler(37)}`],
  ["a GitHub token glued to a word", `xghp_${filler(36)}`],
  ["a GitHub token of a letter GitHub does not use", `ghx_${filler(36)}`],
  ["a GitLab token one character short", `glpat-${filler(19, URL_SAFE)}`],
  ["a Slack token with a team of too few digits", `xoxb-${filler(9, DIGITS)}-${filler(10)}`],
  ["a Slack token with a team of too many digits", `xoxb-${filler(14, DIGITS)}-${filler(10)}`],
  ["a Slack token with a short secret", `xoxb-${filler(10, DIGITS)}-${filler(9)}`],
  ["a Slack token of a letter Slack does not use", `xoxz-${filler(10, DIGITS)}-${filler(10)}`],
  ["an AWS key id of lower-case letters", `AKIA${filler(16, BASE32).toLowerCase()}`],
  ["an Anthropic key without its end", `sk-ant-api03-${filler(95, URL_SAFE)}`],
  ["an OpenAI key with a short first part", `sk-${filler(19, URL_SAFE)}T3BlbkFJ${filler(20, URL_SAFE)}`],
  ["an OpenAI key with a short last part", `sk-${filler(20, URL_SAFE)}T3BlbkFJ${filler(19, URL_SAFE)}`],
  ["a text of the shape of an OpenAI key without its mark", `sk-${filler(48, URL_SAFE)}`],
  ["a Google API key one character short", `AIza${filler(34, URL_SAFE)}`],
  ["a Stripe key one character short", `sk_live_${filler(23)}`],
  ["a Stripe key of test mode", `sk_test_${filler(24)}`],
  ["an npm token one character short", `npm_${filler(35)}`],
  ["a public key block", `${BEGIN}PUBLIC KEY-----`],
  ["a boros token one character short", `${BOROS_TOKEN_PREFIX}${filler(42, URL_SAFE)}`],
  ["a boros token one character long", `${BOROS_TOKEN_PREFIX}${filler(44, URL_SAFE)}`],
  ["an ordinary sentence", "the task asks for a token, a key and a secret, and has none of them"],
];

const WORDS_THAT_SAY_A_VALUE_IS_MADE_UP = [
  "example",
  "fake",
  "dummy",
  "test",
  "sample",
  "placeholder",
  "not-a-real",
  "notareal",
  "redacted",
  "xxxx",
  "made-up",
  "madeup",
  "changeme",
];

function borosTokenHolding(word: string): string {
  return `${BOROS_TOKEN_PREFIX}${word}${filler(43 - word.length, URL_SAFE)}`;
}

describe("the table of the formats of keys", () => {
  it("has a fixture line for every kind of the table", () => {
    const fixtureLines = new Map<string, readonly string[]>(Object.entries(FIXTURE_LINES_OF_KIND));
    for (const kind of new Set([...KEY_KINDS, ...Object.keys(PATTERN_OF_KEY_KIND)])) {
      expect(fixtureLines.get(kind)?.length ?? 0, kind).toBeGreaterThan(0);
    }
  });

  it("holds one pattern for each kind it names, and no other", () => {
    expect(Object.keys(PATTERN_OF_KEY_KIND)).toEqual([...KEY_KINDS]);
    expect(Object.keys(FIXTURE_LINES_OF_KIND)).toEqual([...KEY_KINDS]);
  });

  it.each(
    Object.entries(FIXTURE_LINES_OF_KIND).flatMap(([kind, lines]) =>
      lines.map((line) => [kind, line] as const),
    ),
  )("finds a %s in its fixture line", (kind, line) => {
    expect(kindsOfKeysInText(line)).toEqual([kind]);
  });

  it.each(NEAR_MISSES)("finds no key in %s", (_, line) => {
    expect(kindsOfKeysInText(line)).toEqual([]);
  });

  it.each(WORDS_THAT_SAY_A_VALUE_IS_MADE_UP)("takes a value that holds %s for made up", (word) => {
    expect(kindsOfKeysInText(borosTokenHolding(word))).toEqual([]);
    expect(kindsOfKeysInText(borosTokenHolding(filler(word.length, URL_SAFE)))).toEqual(["boros token"]);
  });

  it("reads a word that says a value is made up in capitals too", () => {
    expect(kindsOfKeysInText(`AKIA${filler(9, BASE32)}EXAMPLE`)).toEqual([]);
    expect(kindsOfKeysInText(`${BEGIN}EXAMPLE ${PRIVATE_KEY_END}`)).toEqual([]);
  });

  it("finds a key on a line where another value of its kind is made up", () => {
    const line = `${borosTokenHolding("example")} ${borosTokenHolding("")}`;
    expect(kindsOfKeysInText(line)).toEqual(["boros token"]);
  });

  it("finds each kind once on a line that holds keys of several kinds", () => {
    const line = `${FIXTURE_LINES_OF_KIND["npm token"][0]} ${FIXTURE_LINES_OF_KIND["boros token"][0]} npm_${filler(36, "Zq4")}`;
    expect(kindsOfKeysInText(line)).toEqual(["npm token", "boros token"]);
  });

  it.each(["boros_not-a-real-token", "ghp_a-secret-that-a-program-printed"])(
    "finds no key in %s, a value the tests of boros already use",
    (line) => {
      expect(kindsOfKeysInText(line)).toEqual([]);
    },
  );
});
