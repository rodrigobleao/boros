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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const run = (id: number, name: string, conclusion: string, app = "github-actions") => ({
  id,
  name,
  conclusion,
  status: "completed",
  app: { slug: app },
  html_url: `https://github.com/o/r/runs/${id}`,
});

/** A GitHub that answers from memory: no network. */
function github(runs: unknown[], logs: () => Response) {
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/check-runs")) return json({ total_count: runs.length, check_runs: runs });
    if (url.endsWith("/logs")) return logs();
    return json({
      steps: [
        { name: "Install", conclusion: "success", started_at: null, completed_at: null },
        {
          name: "Test",
          conclusion: "failure",
          started_at: "2026-12-08T10:00:00Z",
          completed_at: "2026-12-08T10:00:09Z",
        },
      ],
    });
  };
  return GitHub.withToken("test", fetch);
}

const text = () => new Response("boom", { headers: { "content-type": "text/plain" } });

describe("the failed jobs of a ref", () => {
  it("returns each failed job with its failing steps and log", async () => {
    const gh = github([run(1, "check", "failure"), run(2, "docs", "success")], text);
    expect(await gh.failedJobs("o/r", "branch")).toEqual([
      {
        job: "check",
        steps: [{ name: "Test", startedAt: "2026-12-08T10:00:00Z", completedAt: "2026-12-08T10:00:09Z" }],
        log: "boom",
      },
    ]);
  });

  it("keeps the step and says why when the log cannot be downloaded", async () => {
    const gh = github([run(1, "check", "failure")], () => json({ message: "Gone" }, 410));
    const [job] = await gh.failedJobs("o/r", "branch");
    expect(job).toMatchObject({ job: "check", steps: [{ name: "Test" }] });
    expect(job && "unavailable" in job ? job.unavailable : "").toContain("Gone");
  });

  it("points at a check that is not a GitHub Actions job", async () => {
    const gh = github([run(3, "external", "timed_out", "circleci")], text);
    expect(await gh.failedJobs("o/r", "branch")).toEqual([
      {
        job: "external",
        steps: [],
        unavailable: "not a GitHub Actions job, see https://github.com/o/r/runs/3",
      },
    ]);
  });
});

describe("running a ref's failed jobs again", () => {
  it("reruns only the failed jobs of the workflow runs behind failed checks", async () => {
    const calls: string[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}${new URL(url).search}`);
      if (url.includes("/check-runs"))
        return json({
          total_count: 2,
          check_runs: [
            { ...run(1, "check", "failure"), check_suite: { id: 11 } },
            { ...run(2, "docs", "success"), check_suite: { id: 12 } },
          ],
        });
      if (url.includes("/actions/runs?"))
        return json({ total_count: 1, workflow_runs: [{ id: 99, conclusion: "failure" }] });
      return json({}, 201);
    };
    await GitHub.withToken("test", fetch).rerunFailed("o/r", "abc");
    expect(calls.filter((c) => c.startsWith("GET /repos/o/r/actions/runs"))).toEqual([
      "GET /repos/o/r/actions/runs?check_suite_id=11",
    ]);
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([
      "POST /repos/o/r/actions/runs/99/rerun-failed-jobs",
    ]);
  });
});

describe("a rerun GitHub refuses", () => {
  const RUNNING = "The workflow run containing this job is already running";

  /** A GitHub with two failed runs, whose rerun requests are all answered with `status` and `message`. */
  function refusing(status: number, message: string) {
    const posts: string[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/check-runs"))
        return json({
          total_count: 1,
          check_runs: [{ ...run(1, "check", "failure"), check_suite: { id: 11 } }],
        });
      if (url.includes("/actions/runs?"))
        return json({
          total_count: 2,
          workflow_runs: [
            { id: 98, conclusion: "failure" },
            { id: 99, conclusion: "failure" },
          ],
        });
      posts.push(`${init?.method} ${new URL(url).pathname}`);
      return json({ message }, status);
    };
    return { gh: GitHub.withToken("test", fetch), posts };
  }

  const reruns = {
    rerunUnsuccessful: (gh: GitHub) => gh.rerunUnsuccessful("o/r", "feat/x"),
    rerunFailed: (gh: GitHub) => gh.rerunFailed("o/r", "feat/x"),
    rerunJob: (gh: GitHub) => gh.rerunJob("o/r", 7),
  };

  it.each(Object.entries(reruns))(
    "counts a run that is already running as requested by %s",
    async (_name, rerun) => {
      await expect(rerun(refusing(403, RUNNING).gh)).resolves.toBeUndefined();
    },
  );

  it("asks the other runs of a ref again after one that is already running", async () => {
    const t = refusing(403, "This workflow is already running");
    await t.gh.rerunUnsuccessful("o/r", "feat/x");
    expect(t.posts).toEqual([
      "POST /repos/o/r/actions/runs/98/rerun-failed-jobs",
      "POST /repos/o/r/actions/runs/99/rerun-failed-jobs",
    ]);
  });

  it.each([
    ["rerunUnsuccessful", /run 98 of feat\/x in o\/r.*Resource not accessible/],
    ["rerunFailed", /run 98 of feat\/x in o\/r.*Resource not accessible/],
    ["rerunJob", /job 7 in o\/r.*Resource not accessible/],
  ] as const)("surfaces any other refusal of %s with what was asked to run", async (name, expected) => {
    const t = refusing(403, "Resource not accessible by integration");
    await expect(reruns[name](t.gh)).rejects.toThrow(expected);
  });
});

describe("release lookups", () => {
  /** A GitHub that answers every request with `body` and `status`. */
  const answering = (status: number, body: unknown) =>
    GitHub.withToken("test", async () => json(body, status));

  it("reads a missing tag as null and a missing release as false", async () => {
    const gh = answering(404, { message: "Not Found" });
    expect(await gh.tagCommit("o/r", "v0.1.0")).toBeNull();
    expect(await gh.hasRelease("o/r", "v0.1.0")).toBe(false);
  });

  it("reads the commit a tag points to", async () => {
    const gh = answering(200, { ref: "refs/tags/v0.1.0", object: { sha: "abc", type: "commit" } });
    expect(await gh.tagCommit("o/r", "v0.1.0")).toBe("abc");
    expect(await gh.hasRelease("o/r", "v0.1.0")).toBe(true);
  });

  it("refuses the merge commit of a pull request that is not merged", async () => {
    const gh = answering(200, { merged: false, merge_commit_sha: "abc" });
    await expect(gh.mergeCommit("o/r", 7)).rejects.toThrow("not merged");
  });
});

describe("reviewPullRequest", () => {
  const review = { body: "### Review round 1", comments: [{ path: "src/a.ts", line: 3, body: "broken" }] };

  /** A GitHub that records the reviews sent to it and refuses those with line comments when `refuses`. */
  function reviewing(refuses: number | null) {
    const gh = GitHub.withToken("test-token");
    const sent: Array<Record<string, unknown>> = [];
    gh.octokit.hook.wrap("request", async (_request, options) => {
      const sentOptions = options as unknown as Record<string, unknown>;
      const comments = sentOptions.comments as unknown[] | undefined;
      sent.push(sentOptions);
      if (refuses && comments)
        throw new RequestError("Line could not be resolved", refuses, {
          request: { method: "POST", url: "https://api.github.test/reviews", headers: {} },
        });
      return { status: 200, url: options.url, headers: {}, data: {} };
    });
    return { gh, sent };
  }

  it("posts the body and every line comment as one comment review", async () => {
    const t = reviewing(null);
    await t.gh.reviewPullRequest("acme/app", 7, { ...review, commit: "abc" });
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({
      pull_number: 7,
      event: "COMMENT",
      commit_id: "abc",
      comments: [{ path: "src/a.ts", line: 3, side: "RIGHT", body: "broken" }],
    });
  });

  it("moves the comments into the body when GitHub refuses their lines", async () => {
    const t = reviewing(422);
    await t.gh.reviewPullRequest("acme/app", 7, review);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.body).toBe("### Review round 1\n\n**src/a.ts:3**\n\nbroken");
  });

  it("fails with GitHub's error on any other refusal", async () => {
    const t = reviewing(404);
    await expect(t.gh.reviewPullRequest("acme/app", 7, review)).rejects.toThrow("Line could not be resolved");
  });
});
