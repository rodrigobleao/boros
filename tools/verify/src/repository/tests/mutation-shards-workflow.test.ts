import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_SHARDS_NEEDED as MIN_SHARDS_NEEDED_OF_THE_TOOL } from "@boros/mutation/constants.ts";
import { describe, expect, it } from "vitest";
import {
  MIN_SHARDS_NEEDED,
  MUTATION_SHARDS,
  SHARD_NUMBERS,
  STEP_OF_THE_ROUND,
  STEP_THAT_COUNTS,
  STEP_THAT_KEEPS_THE_ANSWER,
  STEP_THAT_KEEPS_THE_PART,
  STEP_THAT_PREPARES,
  STEPS_AFTER_THE_COUNT,
  STEPS_AFTER_THE_ROUND,
  STEPS_BEFORE_THE_COUNT,
  STEPS_FROM_COUNT_TO_PREPARATION,
  STEPS_OF_THE_JUDGE,
  STEPS_THAT_FOLLOW_THE_DECISION,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "../../testing/mutation-shards.ts";
import { jobNamed, jobs, REPOSITORY_ROOT, type StepOfVerifyWorkflow } from "../../testing/verify-workflow.ts";
import { doesJobRunForPush, jobsRunForPush } from "../../testing/workflow-conditions.ts";
import { CHECKOUT, pasted } from "../../testing/workflows.ts";

const BRANCH_OF_A_STREAM = { ref: "refs/heads/boros/checks/a-stream" };
const CALL_OF_THE_TOOL = "pnpm mutation --since origin/main --most 3000";
const PULL_OF_THE_TEST_IMAGE = "docker pull busybox";

const [DECIDE, LOOK] = STEPS_THAT_LOOK_FOR_PARTS;
if (DECIDE === undefined || LOOK === undefined) throw new Error("A shard looks for no part.");
const [FOLLOW] = STEPS_THAT_FOLLOW_THE_DECISION;

function scriptThatPullsTestImage(steps: readonly StepOfVerifyWorkflow[]): string | undefined {
  return steps.find(({ run }) => run?.includes(PULL_OF_THE_TEST_IMAGE))?.run;
}

describe("the checks that are listed for the branch of a stream", () => {
  it("hold all 16 shards from the start, since no job is waited for", () => {
    const shards = jobNamed("mutation-shard");

    expect(shards.needs).toBeUndefined();
    expect(doesJobRunForPush("mutation-shard", BRANCH_OF_A_STREAM)).toBe(true);
    expect(MUTATION_SHARDS).toBe(16);
    expect(shards.strategy?.matrix).toEqual({ shard: SHARD_NUMBERS });
  });

  it("wait for another that runs there only in the job mutation, which waits for the shards", () => {
    const running = jobsRunForPush(BRANCH_OF_A_STREAM);
    const waiting = running
      .map((key) => ({ key, needs: [jobNamed(key).needs ?? []].flat() }))
      .filter(({ needs }) => needs.some((needed) => running.includes(String(needed))));

    expect(waiting).toEqual([{ key: "mutation", needs: ["mutation-shard"] }]);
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

describe("the steps of a shard of the mutation gate", () => {
  it("count before the full install and the image, with only what the tool itself needs installed", () => {
    expect(STEPS_BEFORE_THE_COUNT.map(({ uses, run }) => run ?? uses?.split("@")[0])).toEqual([
      CHECKOUT.split("@")[0],
      "pnpm/action-setup",
      "actions/setup-node",
      "pnpm install --frozen-lockfile --filter @boros/mutation...",
    ]);
    expect(STEP_THAT_COUNTS.if).toBeUndefined();
    expect(STEP_THAT_COUNTS["continue-on-error"]).toBeUndefined();
    expect(STEP_THAT_COUNTS.env).toEqual({ SHARD: pasted("matrix.shard") });
  });

  it("count with node, since pnpm may first install what is missing, and only there with the 16 shards", () => {
    expect(STEP_THAT_COUNTS.run).toContain(
      'node tools/mutation/src/cli.ts --since origin/main --needed-of "$MUTATION_SHARDS" |',
    );
    expect(STEP_THAT_COUNTS.run).not.toContain("pnpm");
    expect(JSON.stringify(STEPS_AFTER_THE_COUNT)).not.toContain("MUTATION_SHARDS");
  });

  it("know the least number of needed shards that the tool knows", () => {
    expect(MIN_SHARDS_NEEDED).toBe(MIN_SHARDS_NEEDED_OF_THE_TOOL);
  });

  it("then install, pull, prepare, keep the part, look, keep the answer, follow, try, and leave what was found", () => {
    const [install, pull, ...others] = STEPS_FROM_COUNT_TO_PREPARATION;

    expect(others).toEqual([]);
    expect(install?.run).toBe("pnpm install --frozen-lockfile");
    expect(pull?.run).toContain(PULL_OF_THE_TEST_IMAGE);
    expect(STEPS_AFTER_THE_COUNT).toEqual([
      install,
      pull,
      STEP_THAT_PREPARES,
      STEP_THAT_KEEPS_THE_PART,
      ...STEPS_THAT_LOOK_FOR_PARTS,
      STEP_THAT_KEEPS_THE_ANSWER,
      ...STEPS_THAT_FOLLOW_THE_DECISION,
      STEP_OF_THE_ROUND,
      ...STEPS_AFTER_THE_ROUND,
    ]);
    expect(STEPS_AFTER_THE_ROUND).toHaveLength(1);
  });

  it("pull the image with the script of the job verify, which has no condition there", () => {
    const { steps } = jobNamed("verify");

    expect(scriptThatPullsTestImage(steps)).toBeDefined();
    expect(scriptThatPullsTestImage(steps)).toBe(scriptThatPullsTestImage(STEPS_FROM_COUNT_TO_PREPARATION));
    expect(steps.map((step) => step.if)).toEqual(steps.map(() => undefined));
  });

  it("prepare and try the change of the round, in as many parts and shards as are needed", () => {
    expect(STEP_THAT_PREPARES.run?.split("\n")[0]).toBe(
      `${CALL_OF_THE_TOOL} --prepare "$SHARD/$NEEDED_SHARDS" --prepared "$RUNNER_TEMP/own-part"`,
    );
    expect(STEP_OF_THE_ROUND.run).toContain(
      `${CALL_OF_THE_TOOL} --shard "$SHARD/$NEEDED_SHARDS" --prepared "$RUNNER_TEMP/parts" |`,
    );
    expect(STEP_THAT_PREPARES.env).toEqual({ SHARD: pasted("matrix.shard") });
    expect(STEP_OF_THE_ROUND.env).toEqual({ SHARD: pasted("matrix.shard") });
  });

  it("keep the part for a day and never replace it, so that a shard that is run again splits as the others", () => {
    expect(STEP_THAT_KEEPS_THE_PART.uses).toBe(STEPS_AFTER_THE_ROUND[0]?.uses);
    expect(STEP_THAT_KEEPS_THE_PART.with).toEqual({
      name: `mutation-part-${pasted("matrix.shard")}`,
      path: `${pasted("runner.temp")}/own-part/part-${pasted("matrix.shard")}-of-${pasted("env.NEEDED_SHARDS")}.json`,
      "if-no-files-found": "ignore",
      overwrite: false,
      "retention-days": 1,
    });
  });

  it("keep the answer under one name in every shard and attempt, and never replace the one that is kept", () => {
    expect(STEP_THAT_KEEPS_THE_ANSWER.uses).toBe(STEP_THAT_KEEPS_THE_PART.uses);
    expect(STEP_THAT_KEEPS_THE_ANSWER.if).not.toContain("run_attempt");
    expect(STEP_THAT_KEEPS_THE_ANSWER.with).toEqual({
      name: "mutation-parts-or-hash",
      path: `${pasted("runner.temp")}/own-answer/split`,
      "if-no-files-found": "ignore",
      overwrite: false,
      "retention-days": 1,
    });
  });

  it("know the part by the name that the tool gives its file", () => {
    const writesThePart = readFileSync(
      join(REPOSITORY_ROOT, "tools/mutation/src/shards/prepare-part.ts"),
      "utf8",
    );

    expect(writesThePart).toContain(`part-\${part.index}-of-\${part.count}.json`);
  });

  it("look for the parts and the decision with the pinned action that brings the results, in one folder and with no token", () => {
    const [bringsResults] = STEPS_OF_THE_JUDGE;

    expect(LOOK.uses).toBe(bringsResults?.uses);
    expect(LOOK.with).toEqual({
      pattern: "mutation-part*",
      path: `${pasted("runner.temp")}/parts`,
      "merge-multiple": true,
    });
    expect(bringsResults?.with?.["pattern"]).toBe("mutation-shard-*");
  });

  it("decide before each look and after the last one", () => {
    const { length } = STEPS_THAT_LOOK_FOR_PARTS;

    expect(length % 2).toBe(1);
    expect(STEPS_THAT_LOOK_FOR_PARTS).toEqual(
      Array.from({ length }, (_, place) => (place % 2 === 0 ? DECIDE : LOOK)),
    );
    expect(DECIDE.env).toEqual({ SHARD: pasted("matrix.shard") });
  });

  it("follow the decision before each new look for it and after the last one", () => {
    const { length } = STEPS_THAT_FOLLOW_THE_DECISION;

    expect(length % 2).toBe(1);
    expect(STEPS_THAT_FOLLOW_THE_DECISION).toEqual(
      Array.from({ length }, (_, place) => (place % 2 === 0 ? FOLLOW : LOOK)),
    );
  });

  it("cannot fail the shard between the image and the round, nor go on without a limit", () => {
    const { length } = STEPS_FROM_COUNT_TO_PREPARATION;
    const stepsBeforeTheRound = STEPS_AFTER_THE_COUNT.slice(
      length,
      STEPS_AFTER_THE_COUNT.indexOf(STEP_OF_THE_ROUND),
    );

    expect(stepsBeforeTheRound).toContain(STEP_THAT_KEEPS_THE_ANSWER);
    for (const step of stepsBeforeTheRound) {
      expect(step["continue-on-error"]).toBe(true);
      expect(step["timeout-minutes"]).toBeLessThanOrEqual(20);
    }
    expect(STEP_OF_THE_ROUND["continue-on-error"]).toBeUndefined();
    expect(jobNamed("mutation-shard")["timeout-minutes"]).toBe(75);
  });

  it("leave for the job mutation, whatever became of the shard, all that the count and the round wrote", () => {
    expect(STEPS_AFTER_THE_ROUND[0]?.if).toBe("always()");
    expect(STEPS_AFTER_THE_ROUND[0]?.with).toMatchObject({
      name: `mutation-shard-${pasted("matrix.shard")}`,
      path: `${pasted("runner.temp")}/mutation`,
    });
  });
});
