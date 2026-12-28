import { describe, expect, it } from "vitest";
import { jobNamed, jobs } from "./testing/verify-workflow.ts";
import { doesJobRunForPush } from "./testing/workflow-conditions.ts";
import { CHECKOUT, pasted } from "./testing/workflows.ts";

const TRUNK = "refs/heads/main";
const BRANCH_OF_A_STREAM = "refs/heads/boros/checks/a-stream";
const CALL_OF_THE_TESTS = /\bpnpm\b.*\btest\b|\bvitest\b/;
const DIVISION = /--shard=(.*)\/(\d+)$/;

const verify = jobNamed("verify");

function commandsOfTestsInJob(key: string): string[] {
  return jobNamed(key).steps.flatMap(({ run = "" }) => (CALL_OF_THE_TESTS.test(run) ? [run] : []));
}

function divisionOfTestFiles() {
  const [, part, count] = DIVISION.exec(commandsOfTestsInJob("verify")[0] ?? "") ?? [];
  if (part === undefined || count === undefined) throw new Error("The command of the tests divides nothing.");
  return { part, count: Number(count) };
}

describe("the parts of the job verify", () => {
  it("are all those that the command divides the test files by, each once, so that every file runs", () => {
    const { count } = divisionOfTestFiles();

    expect(verify.strategy?.matrix).toEqual({ part: Array.from({ length: count }, (_, place) => place + 1) });
  });

  it("are two", () => {
    expect(divisionOfTestFiles().count).toBe(2);
  });

  it("each run the files of their own number, and not all the same ones", () => {
    expect(divisionOfTestFiles().part).toBe(pasted("matrix.part"));
  });

  it("run the tests in one command, the last, with one retry and the config that names a test it saved", () => {
    const command = `pnpm test --retry=1 --config vitest.forge.config.ts --shard=${pasted("matrix.part")}/2`;

    expect(commandsOfTestsInJob("verify")).toEqual([command]);
    expect(verify.steps.at(-1)).toEqual({ run: command });
  });

  it("make the machine ready as each other, with the whole history, the install and the image", () => {
    const [checkout, ...others] = verify.steps.slice(0, -1);

    expect(checkout).toEqual({
      uses: CHECKOUT,
      with: { "fetch-depth": 0, "persist-credentials": false },
    });
    expect(others.map(({ uses, run }) => run ?? uses?.split("@")[0])).toEqual([
      "pnpm/action-setup",
      "actions/setup-node",
      "pnpm install --frozen-lockfile",
      expect.stringContaining("docker pull busybox"),
    ]);
  });

  it("start at once, have 20 minutes each, and do not stop each other when one fails", () => {
    expect(verify.strategy).toEqual({ "fail-fast": false, matrix: expect.anything() });
    expect(verify["timeout-minutes"]).toBe(20);
  });

  it("cannot fail unseen, as a whole or in a step", () => {
    expect(verify["continue-on-error"]).toBeUndefined();
    expect(verify.steps.filter((step) => step["continue-on-error"] !== undefined)).toEqual([]);
    expect(verify.steps.filter((step) => step.if !== undefined)).toEqual([]);
  });
});

describe("the skip of the tests on a trunk whose tree already passed", () => {
  it("covers both parts, which run on a trunk that nobody checked and on the branch of a stream", () => {
    expect(doesJobRunForPush("verify", { ref: TRUNK, runFoundForTree: "41" })).toBe(false);
    expect(doesJobRunForPush("verify", { ref: TRUNK })).toBe(true);
    expect(doesJobRunForPush("verify", { ref: BRANCH_OF_A_STREAM })).toBe(true);
  });

  it("does not depend on the part", () => {
    expect(verify.if).toBeDefined();
    expect(verify.if).not.toContain("matrix");
  });

  it("leaves no part to another job, which would have a condition of its own", () => {
    const jobsWithTests = Object.keys(jobs).filter((key) => commandsOfTestsInJob(key).length > 0);
    const jobsWithPart = jobsWithTests.filter((key) => commandsOfTestsInJob(key).join().includes("--shard"));

    expect(jobsWithTests.sort()).toEqual(["sandbox-on-macos", "verify"]);
    expect(jobsWithPart).toEqual(["verify"]);
  });
});
