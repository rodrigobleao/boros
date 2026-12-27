import { describe, expect, it } from "vitest";
import { jobNamed } from "./testing/verify-workflow.ts";
import { doesJobRunForPush, jobsRunForPush } from "./testing/workflow-conditions.ts";

const TRUNK = "refs/heads/main";
const BRANCH_OF_A_STREAM = "refs/heads/boros/checks/a-stream";
const BRANCH_OF_WORK_BY_HAND = "refs/heads/boros/checks/hand-a-fix";

describe("the job static of the workflow, which asks what the gates of this machine ask", () => {
  it("does not run for a branch that boros pushes for a stream, whose gates answered here", () => {
    expect(doesJobRunForPush("static", { ref: BRANCH_OF_A_STREAM })).toBe(false);
  });

  it("runs for a push made by hand to the trunk, when no earlier run had its tree", () => {
    expect(doesJobRunForPush("static", { ref: TRUNK })).toBe(true);
  });

  it("runs for a branch of work by hand, where the job that looks for an earlier run is skipped", () => {
    expect(doesJobRunForPush("earlier-run", { ref: BRANCH_OF_WORK_BY_HAND })).toBe(false);
    expect(doesJobRunForPush("static", { ref: BRANCH_OF_WORK_BY_HAND })).toBe(true);
  });

  it("does not run on a trunk that stands on an earlier run, which it waits to be told of", () => {
    expect(jobNamed("static").needs).toBe("earlier-run");
    expect(doesJobRunForPush("static", { ref: TRUNK, runFoundForTree: "41" })).toBe(false);
  });

  it.each(["refs/pull/7/merge", "refs/heads/a-branch", "refs/heads/boros/checks-of-mine", "refs/tags/a-tag"])(
    "would run for %s, since only the branches of streams are left out",
    (ref) => {
      expect(doesJobRunForPush("static", { ref })).toBe(true);
    },
  );

  it("keeps its name and runs lint, typecheck and rules", () => {
    expect(jobNamed("static").name).toBeUndefined();
    expect(jobNamed("static").steps.flatMap((step) => step.run ?? [])).toEqual([
      "pnpm install --frozen-lockfile",
      "pnpm lint",
      "pnpm typecheck",
      "pnpm rules",
    ]);
  });
});

describe("the jobs of the workflow that run beside static", () => {
  const forEveryBranchOfChecks = [
    "key-scan",
    "mutation",
    "mutation-shard",
    "pattern-scan",
    "sandbox-on-macos",
    "verify",
  ];

  it("are the same for a stream as for work by hand", () => {
    expect(jobsRunForPush({ ref: BRANCH_OF_A_STREAM })).toEqual(forEveryBranchOfChecks);
    expect(jobsRunForPush({ ref: BRANCH_OF_WORK_BY_HAND })).toEqual(
      [...forEveryBranchOfChecks, "static"].sort(),
    );
  });

  it("are all that judge the tree on a trunk that nobody checked, and none of them on one that stands on a run", () => {
    expect(jobsRunForPush({ ref: TRUNK })).toEqual([
      "earlier-run",
      "key-scan",
      "pattern-scan",
      "sandbox-on-macos",
      "static",
      "verify",
    ]);
    expect(jobsRunForPush({ ref: TRUNK, runFoundForTree: "41" })).toEqual([
      "earlier-run",
      "key-scan",
      "stands-on-run",
    ]);
  });
});
