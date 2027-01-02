import { afterEach, describe, expect, it, vi } from "vitest";
import { saidBy } from "../../testing/runtime.ts";
import { attempt, call } from "../rest.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ISSUES = "/repos/acme/shop/issues";
const NO_ANSWER = `GitHub gave no answer to GET ${ISSUES}: `;

describe("a call to GitHub that fails with nothing that says why", () => {
  const reach = { api: "https://api.example", token: "a-secret", timeoutMs: 5_000 };
  const NOTHING_SAID = `${NO_ANSWER}what failed did not say why.`;

  it.each([
    ["an error with no message and no cause", new Error()],
    ["an error whose cause is an error with no message", new Error("", { cause: new Error() })],
    ["a text, which is no error", "it broke"],
    ["something whose message is not a text", { message: 404, cause: { message: 500 } }],
    ["nothing at all", undefined],
  ])("says that nothing said why, when what failed is %s", async (_what, thrown) => {
    vi.stubGlobal("fetch", () => Promise.reject(thrown));
    const said = await saidBy(call(reach, "GET", ISSUES));
    expect(said).toBe(NOTHING_SAID);
    expect(await saidBy(attempt(reach, "GET", ISSUES))).toBe(NOTHING_SAID);
    expect(said).not.toContain("undefined");
  });

  it("says what the error said when its cause says nothing", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(new Error("fetch failed for a-secret", { cause: { code: "ECONNRESET" } })),
    );
    const said = await saidBy(attempt(reach, "GET", ISSUES));
    expect(said).toBe(`${NO_ANSWER}fetch failed for [the secret]`);
    expect(said).not.toContain("undefined");
  });

  it("says what the cause said before what the error said, and hides the secret in it", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(new Error("fetch failed", { cause: new Error("refused a-secret") })),
    );
    expect(await saidBy(call(reach, "GET", ISSUES))).toBe(`${NO_ANSWER}refused [the secret]`);
  });
});
