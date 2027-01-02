import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API, encoded, REACH } from "../../testing/log-reading.ts";
import { fetchLogOfActionsJob } from "../logs.ts";

afterEach(() => vi.unstubAllGlobals());

const SIGNED = "https://logs.example/blob-7?sig=a-signature";
const ADDRESS_OF_LOG = /logs\.example|blob-7|sig=|a-signature/;

const pointing = (location = SIGNED, status = 302) => new Response(null, { status, headers: { location } });

type Answer = () => Response | Promise<Response>;

function answerWith(first: Answer, atAddressOfLog: Answer = () => new Response("not asked for")): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: unknown) => {
    asked.push(String(address));
    return String(address).endsWith("/logs") ? first() : atAddressOfLog();
  });
  return asked;
}

const readLogOfJob = () => fetchLogOfActionsJob(REACH, "shop/books", 7);

const breaking = (failure: Error) => () =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(encoded("a first line\n")),
      pull: (controller) => controller.error(failure),
    }),
  );

const failing = (failure: Error) => () => Promise.reject(failure);

const LOST = new TypeError(`fetch failed: ${SIGNED}`);
const OUT_OF_TIME = new DOMException("The operation was aborted due to timeout", "TimeoutError");

describe("the log of a check, as GitHub hands it over", () => {
  it.each([301, 302, 303, 307, 308])("is read where GitHub points to with %i", async (status) => {
    const asked = answerWith(
      () => pointing(SIGNED, status),
      () => new Response("3 tests failed\n"),
    );
    expect(await readLogOfJob()).toEqual({
      kind: "read",
      tail: "3 tests failed\n",
      ranOutOfTime: false,
      couldTellNothing: false,
      refusedLists: "",
    });
    expect(asked).toEqual([`${API}/repos/shop/books/actions/jobs/7/logs`, SIGNED]);
  });

  it("is an empty log when GitHub sends no body", async () => {
    answerWith(pointing, () => new Response(null));
    expect(await readLogOfJob()).toEqual({
      kind: "read",
      tail: "",
      ranOutOfTime: false,
      couldTellNothing: false,
      refusedLists: "",
    });
  });

  it.each([404, 410])(
    "is absent when GitHub answers %i, at its API or where it points to",
    async (status) => {
      const gone = () => new Response("a log that is not there", { status });
      answerWith(gone);
      expect(await readLogOfJob()).toEqual({ kind: "absent" });

      answerWith(pointing, gone);
      expect(await readLogOfJob()).toEqual({ kind: "absent" });
    },
  );
});

describe("a log that could not be read", () => {
  it.each<{ what: string; first: Answer; there?: Answer; why: string }>([
    {
      what: "GitHub does not take the secret",
      first: () => Response.json({ message: "Bad credentials" }, { status: 401 }),
      why: "GitHub answered 401",
    },
    {
      what: "a right is missing",
      first: () => Response.json({ message: "Resource not accessible" }, { status: 403 }),
      why: "GitHub answered 403",
    },
    {
      what: "GitHub answers the call itself",
      first: () => new Response("no log", { status: 200 }),
      why: "GitHub answered 200",
    },
    {
      what: "GitHub points nowhere",
      first: () => new Response(null, { status: 302 }),
      why: "GitHub pointed to no address that can be read",
    },
    {
      what: "GitHub points to what is no address",
      first: () => pointing("https://logs.example:blob-7"),
      why: "GitHub pointed to no address that can be read",
    },
    {
      what: "GitHub points to an address of another scheme",
      first: () => pointing(SIGNED.replace("https:", "http:")),
      why: "GitHub pointed to an address that is not reached the way its API is",
    },
    {
      what: "its download is refused",
      first: pointing,
      there: () => new Response(SIGNED, { status: 403 }),
      why: "its download was answered with 403",
    },
    {
      what: "its download is said to be somewhere else again",
      first: pointing,
      there: () => pointing("https://logs.example/blob-8"),
      why: "its download failed",
    },
  ])("says so, and why, without its address, when $what", async ({ first, there, why }) => {
    const asked = answerWith(first, there);
    const log = await readLogOfJob();
    expect(log).toEqual({ kind: "unreadable", why });
    expect(JSON.stringify(log)).not.toMatch(ADDRESS_OF_LOG);
    expect(asked).toHaveLength(there === undefined ? 1 : 2);
  });
});

const limited = (init: ResponseInit = {}, message = "No") =>
  Response.json({ message }, { status: 403, ...init });

describe("a log that nobody gave an answer about", () => {
  it.each<{ what: string; first: Answer; there?: Answer; why: string }>([
    { what: "GitHub does not answer", first: failing(LOST), why: "GitHub gave no answer" },
    {
      what: "GitHub does not answer in time",
      first: failing(OUT_OF_TIME),
      why: "the time to read it ran out",
    },
    {
      what: "GitHub fails",
      first: () => new Response(SIGNED, { status: 502, headers: { location: SIGNED } }),
      why: "GitHub answered 502",
    },
    {
      what: "GitHub is asked too often",
      first: () => new Response(null, { status: 429 }),
      why: "GitHub answered 429",
    },
    {
      what: "GitHub says in words that a limit was passed",
      first: () => limited({}, "API rate limit exceeded"),
      why: "GitHub answered 403",
    },
    { what: "its download fails", first: pointing, there: failing(LOST), why: "its download failed" },
    {
      what: "its download does not start in time",
      first: pointing,
      there: failing(OUT_OF_TIME),
      why: "the time to read it ran out",
    },
    {
      what: "the place where it is fails",
      first: pointing,
      there: () => new Response(SIGNED, { status: 503 }),
      why: "its download was answered with 503",
    },
    {
      what: "the place where it is says in how long to ask again",
      first: pointing,
      there: () => limited({ headers: { "retry-after": "5" } }),
      why: "its download was answered with 403",
    },
    {
      what: "its download breaks off in the middle",
      first: pointing,
      there: breaking(LOST),
      why: "its download broke off in the middle",
    },
    {
      what: "its download does not end in time",
      first: pointing,
      there: breaking(OUT_OF_TIME),
      why: "the time to read it ran out",
    },
  ])("names the call, and says why without its address, when $what", async ({ first, there, why }) => {
    const asked = answerWith(first, there);
    const log = await readLogOfJob();
    const silence = log.kind === "unanswered" ? log.silence : undefined;
    expect(silence).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(silence?.message).toBe(
      `GitHub did not hand over the log that GET /repos/shop/books/actions/jobs/7/logs asks for: ${why}`,
    );
    expect(asked).toHaveLength(there === undefined ? 1 : 2);
  });
});

describe("the calls for a log", () => {
  it("give the secret to GitHub alone, and follow no address by themselves", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (address: unknown, { headers, redirect }: RequestInit) => {
      sent.push([String(address), new Headers(headers).get("authorization"), redirect]);
      return sent.length === 1 ? pointing() : new Response("3 tests failed\n");
    });
    await readLogOfJob();
    expect(sent).toEqual([
      [`${API}/repos/shop/books/actions/jobs/7/logs`, `Bearer ${REACH.token}`, "manual"],
      [SIGNED, null, "manual"],
    ]);
  });
});
