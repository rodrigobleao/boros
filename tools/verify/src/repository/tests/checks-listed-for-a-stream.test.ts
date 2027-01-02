import { describe, expect, it } from "vitest";
import { MUTATION_SHARDS, SHARD_NUMBERS } from "../../testing/mutation-shards.ts";
import { jobNamed, jobs } from "../../testing/verify-workflow.ts";
import { doesJobRunForPush, jobsRunForPush } from "../../testing/workflow-conditions.ts";
import { pasted } from "../../testing/workflows.ts";

const BRANCH_OF_A_STREAM = { ref: "refs/heads/boros/checks/a-stream" };

describe("the checks that are listed for the branch of a stream", () => {
  it("hold all 16 shards once the look for an earlier run found none or failed, and wait for no other job", () => {
    const shards = jobNamed("mutation-shard");

    expect(shards.needs).toBe("earlier-run");
    expect(doesJobRunForPush("mutation-shard", BRANCH_OF_A_STREAM)).toBe(true);
    expect(doesJobRunForPush("mutation-shard", { ...BRANCH_OF_A_STREAM, hasLookFailed: true })).toBe(true);
    expect(MUTATION_SHARDS).toBe(16);
    expect(shards.strategy?.matrix).toEqual({ shard: SHARD_NUMBERS });
  });

  it("hold neither the shards nor the job mutation, which would find no status, when the tree already passed", () => {
    const standing = { ...BRANCH_OF_A_STREAM, runFoundForTree: "41" };

    expect(doesJobRunForPush("mutation-shard", standing)).toBe(false);
    expect(doesJobRunForPush("mutation", standing)).toBe(false);
  });

  it("wait for the look for an earlier run where they judge the tree, and for the shards in the job mutation", () => {
    const running = jobsRunForPush(BRANCH_OF_A_STREAM);
    const waiting = running
      .map((key) => ({ key, needs: [jobNamed(key).needs ?? []].flat() }))
      .filter(({ needs }) => needs.some((needed) => running.includes(String(needed))));

    expect(waiting).toEqual([
      { key: "mutation", needs: ["earlier-run", "mutation-shard"] },
      { key: "mutation-shard", needs: ["earlier-run"] },
      { key: "pattern-scan", needs: ["earlier-run"] },
      { key: "verify", needs: ["earlier-run"] },
    ]);
  });

  it("keep the names that boros and the project files know", () => {
    const names = Object.fromEntries(Object.entries(jobs).map(([key, job]) => [key, job.name ?? key]));

    expect(names).toEqual({
      "earlier-run": "earlier-run",
      "stands-on-run": `stands on run ${pasted("needs.earlier-run.outputs.run")}`,
      static: "static",
      verify: `verify part ${pasted("matrix.part")}`,
      "key-scan": "key-scan",
      "pattern-scan": "pattern-scan",
      "mutation-shard": `mutation shard ${pasted("matrix.shard")}`,
      mutation: "mutation",
    });
  });
});
