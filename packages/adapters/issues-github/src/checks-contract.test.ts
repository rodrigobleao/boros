import { describeRemoteChecks, type RanCheck } from "@boros/application/testing";
import { CommitIdSchema } from "@boros/kernel";
import { afterEach } from "vitest";
import { GitHubChecks } from "./checks.ts";
import type { FakeAnswer } from "./testing/fake-github.ts";
import { REPOSITORY, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

/** How GitHub says that a check ended, or that it has not. */
function runOf(id: number, check: RanCheck) {
  const [status, conclusion] =
    check.kind === "ended-well"
      ? ["completed", "success"]
      : check.kind === "refused"
        ? ["completed", "failure"]
        : ["in_progress", null];
  return {
    id,
    name: check.name,
    status,
    conclusion,
    html_url: `https://github.com/${REPOSITORY}/runs/${id}`,
  };
}

describeRemoteChecks("the checks that GitHub runs on a commit", async () => {
  const { github, helper } = await stage.open();
  const answers = new Map<string, FakeAnswer>();
  github.answer = (call) => answers.get(call.path);
  // A clock that each wait moves by as long as it says, so that no case waits at all.
  let clock = 1_000_000;
  let commits = 0;
  let runs = 0;
  return {
    checks: new GitHubChecks({
      api: github.url,
      timeoutMs: 300,
      now: () => clock,
      pause: async (ms) => {
        clock += ms;
      },
    }),
    project: shopWith(helper.program, { checks: { repository: REPOSITORY, timeoutMinutes: 10 } }),
    commit: (ran) => {
      commits += 1;
      const commit = CommitIdSchema.parse(commits.toString(16).padStart(40, "0"));
      const check_runs = ran.map((check) => {
        runs += 1;
        if (check.kind === "refused") {
          const logs = `/repos/${REPOSITORY}/actions/jobs/${runs}/logs`;
          answers.set(logs, { status: 302, headers: { location: `/blob/${runs}` } });
          answers.set(`/blob/${runs}`, { status: 200, body: `${check.why}\n` });
        }
        return runOf(runs, check);
      });
      const path = `/repos/${REPOSITORY}/commits/${commit}/check-runs?per_page=100`;
      answers.set(path, { status: 200, body: { check_runs } });
      return commit;
    },
    startedOver: () => github.calls.filter((call) => call.method !== "GET").length,
  };
});
