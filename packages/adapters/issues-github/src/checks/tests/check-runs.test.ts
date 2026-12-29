import { CommitIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API, REACH } from "../../testing/log-reading.ts";
import { fetchEveryRunOfCommit } from "../check-runs.ts";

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
    const started_at = "2026-12-27T12:00:00Z";
    const html_url = "https://github.com/shop/books/runs/7";
    const seen = { ...ENDED, started_at, html_url, check_suite: { id: 3 } };
    const unknown = { started_at: null, html_url: null, check_suite: null };
    const going = { ...ENDED, id: 8, status: "queued", conclusion: null, ...unknown };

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
    ["a start that is no moment", { ...ENDED, started_at: "at noon" }],
    ["a page that is no text", { ...ENDED, html_url: 7 }],
    ["a suite with no number", { ...ENDED, check_suite: {} }],
  ])("are not read when one of them has %s", async (_, run) => {
    await expect(readRunsListedAs({ check_runs: [ENDED, run] })).rejects.toThrow();
  });

  it("are not read from an answer that holds no list of them", async () => {
    await expect(readRunsListedAs({ message: "Not what was asked" })).rejects.toThrow();
  });
});
