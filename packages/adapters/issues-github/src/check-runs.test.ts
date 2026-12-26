import { CommitIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchEveryRunOfCommit } from "./check-runs.ts";
import { API, REACH } from "./testing/log-reading.ts";

afterEach(() => vi.unstubAllGlobals());

const COMMIT = CommitIdSchema.parse("a".repeat(40));
const ENDED = { id: 7, name: "verify", status: "completed", conclusion: "success" };

function readRunsListedAs(body: unknown) {
  vi.stubGlobal("fetch", async () => Response.json(body));
  return fetchEveryRunOfCommit(REACH, "shop/books", COMMIT);
}

describe("the runs of the checks of a commit", () => {
  it("are asked of the API with the secret, every run of each check, for the most entries of one page", async () => {
    const asked: { address: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal("fetch", async (address: unknown, init?: RequestInit) => {
      asked.push({ address: String(address), init });
      return Response.json({ check_runs: [] });
    });

    expect(await fetchEveryRunOfCommit(REACH, "shop/books", COMMIT)).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.address).toBe(
      `${API}/repos/shop/books/commits/${COMMIT}/check-runs?per_page=100&filter=all`,
    );
    expect(asked[0]?.init).toMatchObject({
      method: "GET",
      headers: { authorization: `Bearer ${REACH.token}` },
    });
  });

  it("are read as GitHub lists them, with what it leaves out or does not know yet", async () => {
    const seen = { ...ENDED, html_url: "https://github.com/shop/books/runs/7", check_suite: { id: 3 } };
    const going = { ...ENDED, id: 8, status: "queued", conclusion: null, html_url: null, check_suite: null };

    expect(await readRunsListedAs({ total_count: 3, check_runs: [seen, going, ENDED] })).toStrictEqual([
      seen,
      going,
      ENDED,
    ]);
  });

  it.each([
    ["a number that is not whole", { ...ENDED, id: 7.5 }],
    ["a name with nothing in it", { ...ENDED, name: "" }],
    ["no status", { ...ENDED, status: undefined }],
    ["no word of how it ended", { ...ENDED, conclusion: undefined }],
    ["a page that is no text", { ...ENDED, html_url: 7 }],
    ["a suite with no number", { ...ENDED, check_suite: {} }],
  ])("are not read when one of them has %s", async (_, run) => {
    await expect(readRunsListedAs({ check_runs: [ENDED, run] })).rejects.toThrow();
  });

  it("are not read from an answer that holds no list of them", async () => {
    await expect(readRunsListedAs({ message: "Not what was asked" })).rejects.toThrow();
  });
});
