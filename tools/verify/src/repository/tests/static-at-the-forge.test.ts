import { describe, expect, it } from "vitest";
import { jobNamed } from "../../testing/verify-workflow.ts";
import { doesJobRunForPush, jobsRunForPush } from "../../testing/workflow-conditions.ts";

const TRUNK = "refs/heads/main";
const BRANCH_OF_A_STREAM = "refs/heads/boros/checks/a-stream";
const BRANCH_OF_WORK_BY_HAND = "refs/heads/boros/checks/hand-a-fix";
const BRANCH_OF_THE_TRUNK_BY_ITSELF = "refs/heads/boros/checks/+trunk";

describe("the job static of the workflow, which asks what the gates of this machine ask", () => {
  it("does not run for a branch that boros pushes for a stream, whose gates answered here", () => {
    expect(doesJobRunForPush("static", { ref: BRANCH_OF_A_STREAM })).toBe(false);
  });

  it.each([
    ["a push made by hand to the trunk", TRUNK],
    ["a branch of work by hand", BRANCH_OF_WORK_BY_HAND],
  ])("runs for %s, unless it is told of an earlier run with the same tree", (_, ref) => {
    expect(jobNamed("static").needs).toBe("earlier-run");
    expect(doesJobRunForPush("static", { ref })).toBe(true);
    expect(doesJobRunForPush("static", { ref, runFoundForTree: "41" })).toBe(false);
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

describe("the jobs of the workflow that run for a push", () => {
  const ofAStream = ["earlier-run", "key-scan", "mutation", "mutation-shard", "pattern-scan", "verify"];
  const ofWorkByHand = [...ofAStream, "static"].sort();
  const ofTheTrunkByItself = ["key-scan", "mutation", "mutation-shard", "pattern-scan", "verify"];
  const ofTheTrunk = ["earlier-run", "key-scan", "pattern-scan", "static", "verify"];
  const whereTheTreePassed = ["earlier-run", "key-scan", "stands-on-run"];

  it.each([
    ["the branch of a stream", BRANCH_OF_A_STREAM, ofAStream],
    ["a branch of work by hand", BRANCH_OF_WORK_BY_HAND, ofWorkByHand],
    ["the trunk", TRUNK, ofTheTrunk],
  ])(
    "to %s are all that judge it when no earlier run had its tree or the look for one failed, and none when one had",
    (_, ref, whenNoRunWasFound) => {
      expect(jobsRunForPush({ ref })).toEqual(whenNoRunWasFound);
      expect(jobsRunForPush({ ref, hasLookFailed: true })).toEqual(whenNoRunWasFound);
      expect(jobsRunForPush({ ref, runFoundForTree: "41" })).toEqual(whereTheTreePassed);
    },
  );

  it("to the branch where the trunk is asked about by itself always judge it, since no look is made there", () => {
    expect(jobsRunForPush({ ref: BRANCH_OF_THE_TRUNK_BY_ITSELF })).toEqual(ofTheTrunkByItself);
    expect(jobsRunForPush({ ref: BRANCH_OF_THE_TRUNK_BY_ITSELF, runFoundForTree: "41" })).toEqual(
      ofTheTrunkByItself,
    );
  });
});
