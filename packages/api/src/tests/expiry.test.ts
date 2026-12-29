import { TEST_PROJECT } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessFileSchema, mintToken } from "../access.ts";
import { type Served, serve } from "../testing/served.ts";

const DAY_MS = 86_400_000;
const shop = `/v1/projects/${TEST_PROJECT.id}`;

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(async () => {
  await served.close();
});

async function answer(token: string | undefined) {
  const response = await fetch(`${served.url}${shop}/streams`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return {
    status: response.status,
    challenge: response.headers.get("www-authenticate"),
    type: response.headers.get("content-type"),
    body: await response.text(),
  };
}

describe("a token with a date", () => {
  it("works before its date and is refused from it, like a token nobody knows", async () => {
    const token = served.mintExpiring("ana", InstantSchema.parse(served.clock.now() + DAY_MS));
    expect((await answer(token)).status).toBe(200);

    served.clock.advance(DAY_MS - 1);
    expect((await answer(token)).status).toBe(200);

    served.clock.advance(1);
    const expired = await answer(token);
    expect(expired.status).toBe(401);
    expect(expired).toEqual(await answer("boros_not-a-real-token"));
  });

  it("leaves a token with no date working at any time", async () => {
    served.clock.advance(1_000 * DAY_MS);
    expect((await answer(served.tokens.ana)).status).toBe(200);
  });
});

describe("the access file", () => {
  it("still parses without a date, and keeps one when there is one", () => {
    const { entry } = mintToken("ana");
    expect(entry.expiresAt).toBeUndefined();
    expect(AccessFileSchema.parse({ tokens: [entry] }).tokens).toHaveLength(1);
    const dated = mintToken("bia", InstantSchema.parse(5)).entry;
    expect(AccessFileSchema.parse({ tokens: [dated] }).tokens[0]?.expiresAt).toBe(5);
  });

  it("keeps the name and the digest of a token, and never the token", () => {
    const { token, entry } = mintToken("ana");
    expect(entry).toEqual({ name: "ana", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(entry)).not.toContain(token);
  });

  it("refuses an entry with a key it does not know, and a name that is no name", () => {
    const { entry } = mintToken("ana");
    expect(AccessFileSchema.safeParse({ tokens: [{ ...entry, grants: [] }] }).success).toBe(false);
    expect(AccessFileSchema.safeParse({ tokens: [{ ...entry, name: "" }] }).success).toBe(false);
  });
});
