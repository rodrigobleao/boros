import { createServer } from "node:http";
import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { FakeAnswer } from "../../testing/fake-github.ts";
import { saidBy, timedOut } from "../../testing/runtime.ts";
import { REPOSITORY, type Stage, stages } from "../../testing/shop.ts";
import { attempt, CallRefused, call, listOf, type Paging, type Reach } from "../rest.ts";

const stage = stages();
afterEach(() => stage.close());

const ISSUES = `/repos/${REPOSITORY}/issues`;

function reachOf({ github }: Stage, more: Partial<Reach & Paging> = {}): Reach & Paging {
  return { api: github.url, token: github.token, timeoutMs: 5_000, pageSize: 100, maxPages: 10, ...more };
}

const NumbersSchema = z.array(z.object({ number: z.number() }));

/** What boros says of a call that GitHub did not answer, before the reason, which is in the words of the runtime. */
const NO_ANSWER = `GitHub gave no answer to GET ${ISSUES}: `;

async function failureOfCall(opened: Stage, more: Partial<Reach> = {}): Promise<unknown> {
  return call(reachOf(opened, more), "GET", ISSUES).then(
    (answered) => expect.fail(`It answered ${JSON.stringify(answered)}.`),
    (thrown: unknown) => thrown,
  );
}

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

  it("does not follow GitHub to another address, and takes its pointing there for a refusal", async () => {
    const opened = await stage.open();
    const { github } = opened;
    const moved = {
      status: 301,
      headers: { location: "/elsewhere" },
      body: { message: "Moved Permanently" },
    };
    github.answer = (asked) => (asked.path === ISSUES ? moved : undefined);
    const thrown = await failureOfCall(opened);
    expect(thrown).toBeInstanceOf(CallRefused);
    expect(thrown).toMatchObject({
      status: 301,
      message: `GitHub answered 301 to GET ${ISSUES}: Moved Permanently`,
    });
    expect(github.asked()).toEqual([`GET ${ISSUES}`]);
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
});

describe("a call to GitHub whose good answer cannot be read", () => {
  const UNREADABLE = `GitHub answered 200 to GET ${ISSUES}, and the answer could not be read: `;

  it.each<{ what: string; answer: FakeAnswer; why: () => unknown }>([
    {
      what: "is cut in the middle",
      answer: { status: 200, body: '[{ "number": ', breaksOff: true },
      why: () => expect.stringMatching(/./),
    },
    {
      what: "stops coming until the time is over",
      answer: { status: 200, body: '[{ "number": ', neverEnds: true },
      why: timedOut,
    },
    { what: "is empty", answer: { status: 200, body: "" }, why: () => "it is no JSON." },
    { what: "is no JSON", answer: { status: 200, body: "done" }, why: () => "it is no JSON." },
  ])("got no answer, and its error says why, when the body $what", async ({ answer, why }) => {
    const opened = await stage.open();
    opened.github.answer = () => answer;
    const thrown = await failureOfCall(opened, { timeoutMs: 300 });
    expect(thrown).toBeInstanceOf(ForgeGaveNoAnswer);
    const said = String(Reflect.get(Object(thrown), "message"));
    expect(said.slice(0, UNREADABLE.length)).toBe(UNREADABLE);
    expect(said.slice(UNREADABLE.length)).toEqual(await why());
  });
});

describe("a call to GitHub that GitHub did not do", () => {
  it.each<{ what: string; status: number; headers?: Record<string, string>; message?: string }>([
    { what: "a failure of its own", status: 500 },
    { what: "a gateway that failed", status: 502 },
    { what: "too many requests", status: 429 },
    { what: "a limit that says how long to wait", status: 403, headers: { "retry-after": "60" } },
    { what: "a limit with no requests left", status: 403, headers: { "x-ratelimit-remaining": "0" } },
    { what: "a limit told in words", status: 403, message: "You have exceeded a secondary rate limit" },
  ])("got no answer when it is told of $what, $status", async ({ status, headers = {}, message = "No" }) => {
    const opened = await stage.open();
    const { token } = opened.github;
    opened.github.answer = () => ({ status, headers, body: { message: `${message}: ${token}` } });
    const thrown = await failureOfCall(opened);
    expect(thrown).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(thrown).toHaveProperty(
      "message",
      `GitHub answered ${status} to GET ${ISSUES}: ${message}: [the secret]`,
    );
  });

  it.each([401, 403, 404, 422])("was refused when GitHub answers %s", async (status) => {
    const opened = await stage.open();
    const { token } = opened.github;
    const headers = { "x-ratelimit-remaining": "10" };
    opened.github.answer = () => ({ status, headers, body: { message: `No right: ${token}` } });
    const thrown = await failureOfCall(opened);
    expect(thrown).toBeInstanceOf(CallRefused);
    const said = `GitHub answered ${status} to GET ${ISSUES}: No right: [the secret]`;
    expect(thrown).toMatchObject({ status, message: said });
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
