import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

const REPOSITORY_ROOT = join(import.meta.dirname, "../../../..");
const VERIFY_PATH = ".github/workflows/verify.yml";
const RUNNER_OF_MACOS = /^macos-/;
const TESTS_OF_THE_SANDBOX =
  "pnpm test packages/adapters/sandbox-srt/ --retry=1 --config vitest.forge.config.ts";

const KeysSchema = z.record(z.string(), z.unknown());
const JobSchema = z.looseObject({ "runs-on": z.unknown(), steps: z.array(KeysSchema) });
const WorkflowSchema = z.object({ on: z.unknown(), jobs: z.record(z.string(), JobSchema) });

const text = readFileSync(join(REPOSITORY_ROOT, VERIFY_PATH), "utf8");
const workflow = WorkflowSchema.parse(parse(text));

function jobsThatTestTheSandbox() {
  return Object.values(workflow.jobs).filter((job) =>
    job.steps.some((step) => step["run"] === TESTS_OF_THE_SANDBOX),
  );
}

describe("the tests of the sandbox at the remote", () => {
  it("run in one job, on a macOS runner, which runs nothing else but the install", () => {
    const jobs = jobsThatTestTheSandbox();
    expect(jobs.map((job) => job["runs-on"])).toEqual([expect.stringMatching(RUNNER_OF_MACOS)]);
    const commands = jobs.flatMap((job) => job.steps.flatMap((step) => step["run"] ?? []));
    expect(commands).toEqual(["pnpm install --frozen-lockfile", TESTS_OF_THE_SANDBOX]);
  });

  it("run on every push to the trunk and to a branch of the checks, whatever the push changed", () => {
    expect(workflow.on).toEqual({ push: { branches: ["main", "boros/checks/**"] } });
  });

  it("wait for no condition and no other job, and a failure of theirs is one of the workflow", () => {
    const jobs = jobsThatTestTheSandbox();
    expect(jobs.map((job) => Object.keys(job).toSorted())).toEqual([["runs-on", "steps", "timeout-minutes"]]);
    const keysOfSteps = jobs.flatMap((job) => job.steps.flatMap((step) => Object.keys(step)));
    expect([...new Set(keysOfSteps)].toSorted()).toEqual(["run", "uses", "with"]);
  });

  it("are never told that they are held in a sandbox already, which would let them be skipped", () => {
    expect(text).not.toContain("SANDBOX_RUNTIME");
  });
});
