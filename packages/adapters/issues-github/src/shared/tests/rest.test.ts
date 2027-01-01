import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { saidBy, timedOut } from "../../testing/runtime.ts";
import { REPOSITORY, type Stage, stages } from "../../testing/shop.ts";
import { attempt, call, listOf, type Paging, type Reach } from "../rest.ts";

const stage = stages();
afterEach(async () => {
  vi.unstubAllGlobals();
  await stage.close();
});

const ISSUES = `/repos/${REPOSITORY}/issues`;

function reachOf({ github }: Stage, more: Partial<Reach & Paging> = {}): Reach & Paging {
  return { api: github.url, token: github.token, timeoutMs: 5_000, pageSize: 100, maxPages: 10, ...more };
}

const NumbersSchema = z.array(z.object({ number: z.number() }));

/** What boros says of a call that GitHub did not answer, before the reason, which is in the words of the runtime. */
const NO_ANSWER = `GitHub gave no answer to GET ${ISSUES}: `;

describe("a call to GitHub", () => {
  it("carries the secret, the name of boros, and the form and the version of the answers it reads", async () => {
    const opened = await stage.open();
    await call(reachOf(opened), "GET", ISSUES);

    expect(opened.github.asked()).toEqual([`GET ${ISSUES}`]);
    expect(opened.github.calls[0]?.headers).toMatchObject({
      authorization: `Bearer ${opened.github.token}`,
      accept: "application/vnd.github+json",
      "user-agent": "boros",
      "x-github-api-version": "2022-11-28",
    });
  });

  it("writes what it is given, and says that it is JSON", async () => {
    const opened = await stage.open();
    opened.github.open(REPOSITORY);
    const written = JSON.stringify({ body: "A comment." });
    const answered = await call(reachOf(opened), "POST", `${ISSUES}/1/comments`, written);

    expect(answered).toEqual({ id: 1, body: "A comment." });
    expect(opened.github.calls[0]).toMatchObject({ method: "POST", body: written });
    expect(opened.github.calls[0]?.headers["content-type"]).toBe("application/json");
    expect(opened.github.issuesOf(REPOSITORY)[0]?.comments).toEqual(["A comment."]);
  });

  it("answers what GitHub answered", async () => {
    const opened = await stage.open();
    opened.github.open(REPOSITORY, { title: "Sell books" });
    expect(await call(reachOf(opened), "GET", ISSUES)).toMatchObject([{ number: 1, title: "Sell books" }]);
  });

  it("is an error that names the call and what GitHub said of it, on one line", async () => {
    const opened = await stage.open();
    opened.github.answer = () => ({ status: 403, body: { message: " API rate limit\n  exceeded. " } });
    await expect(call(reachOf(opened), "GET", ISSUES)).rejects.toThrow(
      new Error(`GitHub answered 403 to GET ${ISSUES}: API rate limit exceeded.`),
    );
  });

  it("says what GitHub found wrong with what it was sent, when GitHub says that in words", async () => {
    const opened = await stage.open();
    const errors = [
      { resource: "PullRequest", code: "invalid" },
      { code: "custom", message: "No commits between\n main and books" },
      "head",
      { message: "Try another branch." },
    ];
    opened.github.answer = () => ({ status: 422, body: { message: "Validation Failed", errors } });
    await expect(call(reachOf(opened), "POST", ISSUES, "{}")).rejects.toThrow(
      new Error(
        `GitHub answered 422 to POST ${ISSUES}: Validation Failed: No commits between main and books: Try another branch.`,
      ),
    );
  });

  it("repeats a sentence of what GitHub said, and never a page", async () => {
    const opened = await stage.open();
    opened.github.answer = () => ({ status: 422, body: { message: "x".repeat(300) } });
    await expect(call(reachOf(opened), "GET", ISSUES)).rejects.toThrow(
      new Error(`GitHub answered 422 to GET ${ISSUES}: ${"x".repeat(200)}`),
    );
  });

  it("is an error that names the call alone when GitHub said nothing that can be read", async () => {
    const opened = await stage.open();
    opened.github.answer = () => ({ status: 502, body: "<html>Bad gateway</html>" });
    await expect(call(reachOf(opened), "GET", ISSUES)).rejects.toThrow(
      new Error(`GitHub answered 502 to GET ${ISSUES}`),
    );
  });

  it("never says the secret, also when the answer says it back", async () => {
    const opened = await stage.open();
    const { token } = opened.github;
    opened.github.answer = () => ({ status: 401, body: { message: `Bad credentials: ${token} ${token}` } });
    await expect(call(reachOf(opened), "GET", ISSUES)).rejects.toThrow(
      new Error(`GitHub answered 401 to GET ${ISSUES}: Bad credentials: [the secret] [the secret]`),
    );
  });

  it("does not follow GitHub to another address", async () => {
    const opened = await stage.open();
    opened.github.answer = (asked) =>
      asked.path === ISSUES ? { status: 302, headers: { location: "/elsewhere" } } : undefined;
    const said = await saidBy(call(reachOf(opened), "GET", ISSUES));
    expect(opened.github.asked()).toEqual([`GET ${ISSUES}`]);

    // The same call, made bare: what refused the redirect is its cause, and fetch's own words wrap it.
    const thrown = await fetch(`${opened.github.url}${ISSUES}`, { redirect: "error" }).catch(
      (failed: unknown) => failed,
    );
    const underneath = String(Reflect.get(Object(Reflect.get(Object(thrown), "cause")), "message"));
    expect(underneath).not.toBe(String(Reflect.get(Object(thrown), "message")));
    expect(said).toBe(`${NO_ANSWER}${underneath}`);
  });

  it("is given up when GitHub does not answer in time", async () => {
    const opened = await stage.open();
    opened.github.answer = () => "silence";
    const said = await saidBy(call(reachOf(opened, { timeoutMs: 100 }), "GET", ISSUES));
    expect(said).toBe(`${NO_ANSWER}${await timedOut()}`);
  });

  it("says what failed underneath when GitHub cannot be reached", async () => {
    const gone = createServer();
    await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
    const address = gone.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    await new Promise((resolve) => gone.close(resolve));

    const reach = { api: `http://127.0.0.1:${port}`, token: "a-secret", timeoutMs: 5_000 };
    // The same call, made bare: what failed underneath is its cause, and fetch's own words wrap it.
    const thrown = await fetch(`${reach.api}${ISSUES}`).catch((failed: unknown) => failed);
    const underneath = String(Reflect.get(Object(Reflect.get(Object(thrown), "cause")), "message"));
    expect(underneath).not.toBe(String(Reflect.get(Object(thrown), "message")));
    await expect(call(reach, "GET", ISSUES)).rejects.toThrow(new Error(`${NO_ANSWER}${underneath}`));
  });

  it("is an error that names the call when GitHub took the call and sent back no JSON", async () => {
    const opened = await stage.open();
    opened.github.answer = () => ({ status: 200, body: "done" });
    await expect(call(reachOf(opened), "GET", ISSUES)).rejects.toThrow(
      new Error(`GitHub answered 200 to GET ${ISSUES}, and the answer could not be read: it is no JSON.`),
    );
  });
});

describe("a call to GitHub that may be refused", () => {
  it("answers what GitHub answered, as a call does", async () => {
    const opened = await stage.open();
    opened.github.open(REPOSITORY, { title: "Sell books" });

    expect(await attempt(reachOf(opened), "GET", ISSUES)).toMatchObject({
      kind: "answered",
      body: [{ number: 1, title: "Sell books" }],
    });
  });

  it("answers a refusal with its status and the error that a call would be", async () => {
    const opened = await stage.open();
    const { token } = opened.github;
    opened.github.answer = () => ({ status: 422, body: { message: `Validation Failed for ${token}` } });

    expect(await attempt(reachOf(opened), "POST", ISSUES, "{}")).toEqual({
      kind: "refused",
      status: 422,
      failure: new Error(`GitHub answered 422 to POST ${ISSUES}: Validation Failed for [the secret]`),
    });
  });

  it("is an error, like a call, when GitHub does not answer at all", async () => {
    const opened = await stage.open();
    opened.github.answer = () => "silence";
    const said = await saidBy(attempt(reachOf(opened, { timeoutMs: 100 }), "GET", ISSUES));
    expect(said).toBe(`${NO_ANSWER}${await timedOut()}`);
  });
});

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

describe("a list of GitHub", () => {
  it("is asked for page by page, by the number of the page, until a page comes back short", async () => {
    const opened = await stage.open();
    for (let issue = 0; issue < 5; issue++) opened.github.open(REPOSITORY);
    const filters = { state: "open", direction: "asc" };
    const listed = await listOf(reachOf(opened, { pageSize: 2 }), ISSUES, filters, NumbersSchema);

    expect(listed.map((issue) => issue.number)).toEqual([1, 2, 3, 4, 5]);
    expect(opened.github.asked()).toEqual([
      `GET ${ISSUES}?state=open&direction=asc&per_page=2&page=1`,
      `GET ${ISSUES}?state=open&direction=asc&per_page=2&page=2`,
      `GET ${ISSUES}?state=open&direction=asc&per_page=2&page=3`,
    ]);
  });

  it("goes on after a page that is full, and ends at the first that is not, also when that one is empty", async () => {
    const opened = await stage.open();
    for (let issue = 0; issue < 4; issue++) opened.github.open(REPOSITORY);
    const listed = await listOf(reachOf(opened, { pageSize: 2 }), ISSUES, {}, NumbersSchema);

    expect(listed).toHaveLength(4);
    expect(opened.github.calls).toHaveLength(3);
  });

  it("is read for as many pages as it may be, and no further", async () => {
    const opened = await stage.open();
    for (let issue = 0; issue < 7; issue++) opened.github.open(REPOSITORY);
    const few = reachOf(opened, { pageSize: 2, maxPages: 2 });
    const listed = await listOf(few, ISSUES, { direction: "asc" }, NumbersSchema);

    expect(listed.map((issue) => issue.number)).toEqual([1, 2, 3, 4]);
    expect(opened.github.calls).toHaveLength(2);
  });

  it("is an error when GitHub answers something that is not the list", async () => {
    const opened = await stage.open();
    opened.github.answer = () => ({ status: 200, body: { message: "Moved." } });
    await expect(listOf(reachOf(opened), ISSUES, {}, NumbersSchema)).rejects.toThrow(
      new Error(`GitHub answered GET ${ISSUES} with something that is not the list it was asked for.`),
    );
  });
});
