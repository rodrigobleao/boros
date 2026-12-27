import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { pasted } from "./testing/workflows.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "../../../..");
const VERIFY_PATH = ".github/workflows/verify.yml";
const RUNNER_OF_MACOS = /^macos-/;
const TESTS_OF_THE_SANDBOX =
  "pnpm test packages/adapters/sandbox-srt/ packages/cli/src/trunk-rehearsals-sandbox-scenario.test.ts --retry=1 --config vitest.forge.config.ts";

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

  it("are in a workflow that every push to the trunk and to a branch of the checks starts, whatever it changed", () => {
    expect(workflow.on).toEqual({ push: { branches: ["main", "boros/checks/**"] } });
  });

  it("are left out only where the trunk stands on a run that passed them, and a failure of theirs is one of the workflow", () => {
    const jobs = jobsThatTestTheSandbox();
    expect(jobs.map((job) => [job["needs"], job["if"]])).toEqual([
      ["earlier-run", pasted("!cancelled() && needs.earlier-run.outputs.run == ''")],
    ]);
    expect(jobs.map((job) => Object.keys(job).toSorted())).toEqual([
      ["if", "needs", "runs-on", "steps", "timeout-minutes"],
    ]);
    const keysOfSteps = jobs.flatMap((job) => job.steps.flatMap((step) => Object.keys(step)));
    expect([...new Set(keysOfSteps)].toSorted()).toEqual(["run", "uses", "with"]);
  });

  it("are never told that they are held in a sandbox already, which would let them be skipped", () => {
    expect(text).not.toContain("SANDBOX_RUNTIME");
  });
});
