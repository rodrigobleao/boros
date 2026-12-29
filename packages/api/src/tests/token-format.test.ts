import { BOROS_TOKEN_PREFIX, BOROS_TOKEN_RANDOM_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { mintToken } from "../access.ts";
import { TOKEN_PREFIX } from "../constants.ts";

const BASE64URL_TEXT = /^[A-Za-z0-9_-]*$/;

describe("a token of boros", () => {
  it("has the format that the check of keys of the kernel knows", () => {
    const { token } = mintToken("owner");

    expect(TOKEN_PREFIX).toBe(BOROS_TOKEN_PREFIX);
    expect(token.startsWith(BOROS_TOKEN_PREFIX)).toBe(true);
    expect(token.length - BOROS_TOKEN_PREFIX.length).toBe(BOROS_TOKEN_RANDOM_CHARS);
    expect(token.slice(BOROS_TOKEN_PREFIX.length)).toMatch(BASE64URL_TEXT);
  });
});
