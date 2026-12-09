import { RequestError } from "octokit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHub } from "./github";

function refusal(message: string): RequestError {
  return new RequestError(message, 405, {
    request: { method: "PUT", url: "https://api.github.test/merge", headers: {} },
  });
}

/** A GitHub whose requests are answered here: `merge` fails with `refuses`, `pulls.get` answers `states` in turn. */
function fakeGitHub(refuses: Error | null, states: Array<boolean | Error>) {
  const gh = GitHub.withToken("test-token");
  const calls = { merge: 0, get: 0 };
  gh.octokit.hook.wrap("request", async (_request, options) => {
    const response = { status: 200, url: options.url, headers: {} };
    if (options.method === "PUT") {
      calls.merge++;
      if (refuses) throw refuses;
      return { ...response, data: { merged: true } };
    }
    const state = states[Math.min(calls.get++, states.length - 1)] ?? false;
    if (state instanceof Error) throw state;
    return { ...response, data: { merged: state } };
  });
  return { gh, calls };
}

/** Run a merge to its end, letting every wait between two checks pass. */
async function merge(gh: GitHub): Promise<unknown> {
  const outcome = gh.squashMerge("acme/app", 7, "fix: thing").then(
    () => "merged",
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  return outcome;
}

describe("squashMerge", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("merges without checking the pull request when GitHub accepts", async () => {
    const t = fakeGitHub(null, [false]);
    expect(await merge(t.gh)).toBe("merged");
    expect(t.calls).toEqual({ merge: 1, get: 0 });
  });

  it("waits for a merge already in progress and treats it as merged", async () => {
    const t = fakeGitHub(refusal("Merge already in progress"), [false, false, true]);
    expect(await merge(t.gh)).toBe("merged");
    expect(t.calls).toEqual({ merge: 1, get: 3 });
  });

  it("keeps waiting when a check of the pull request fails", async () => {
    const t = fakeGitHub(refusal("Merge already in progress"), [new Error("bad gateway"), true]);
    expect(await merge(t.gh)).toBe("merged");
  });

  it("fails with GitHub's error when the merge in progress never lands", async () => {
    const refused = refusal("Merge already in progress");
    const t = fakeGitHub(refused, [false]);
    expect(await merge(t.gh)).toBe(refused);
    expect(t.calls.get).toBeGreaterThan(1);
  });

  it("treats a refused merge of an already merged pull request as merged", async () => {
    const t = fakeGitHub(refusal("Pull Request is not mergeable"), [true]);
    expect(await merge(t.gh)).toBe("merged");
  });

  it("fails at once on any other refusal of an unmerged pull request", async () => {
    const refused = refusal("Pull Request is not mergeable");
    const t = fakeGitHub(refused, [false]);
    expect(await merge(t.gh)).toBe(refused);
    expect(t.calls.get).toBe(1);
  });

  it("says both what refused the merge and why it could not be checked", async () => {
    const refused = refusal("Merge already in progress");
    const t = fakeGitHub(refused, [new Error("bad gateway")]);
    const error = await merge(t.gh);
    expect(error).toMatchObject({ cause: refused });
    expect(String(error)).toMatch(/Merge already in progress.*#7.*bad gateway/);
  });
});
