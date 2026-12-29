import { describe, expect, it } from "vitest";
import { readTextOfWorkflow } from "../../testing/verify-workflow.ts";
import { SANDBOX_WORKFLOW_PATH, WORKFLOW_PATH } from "../../testing/workflows.ts";
import { readWorkflow, type Workflow } from "../workflow-shape.ts";

const NAME_OF_THE_WORKFLOW_AND_ITS_JOB = "sandbox-on-macos";
const TESTS_OF_THE_SANDBOX =
  "pnpm test packages/adapters/sandbox-srt/ packages/cli/src/commands/tests/trunk-rehearsals-sandbox-scenario.test.ts --retry=1 --config vitest.forge.config.ts";

const text = readTextOfWorkflow(SANDBOX_WORKFLOW_PATH);

function readSandboxWorkflow(): Workflow {
  const read = readWorkflow(text);
  if (!("workflow" in read)) throw new Error(read.unreadable);
  return read.workflow;
}

const workflow = readSandboxWorkflow();

describe("the workflow that runs the tests of the sandbox on macOS", () => {
  it("starts on Mondays at 08:17 UTC and by hand, and by nothing that a push, a stream or another workflow does", () => {
    expect(workflow.on).toEqual({ schedule: [{ cron: "17 8 * * 1" }], workflow_dispatch: null });
  });

  it("has one job, listed under the name of the workflow", () => {
    expect(Object.keys(workflow.jobs)).toEqual([NAME_OF_THE_WORKFLOW_AND_ITS_JOB]);
    expect(workflow.document).toHaveProperty("name", NAME_OF_THE_WORKFLOW_AND_ITS_JOB);
    expect(workflow.document).not.toHaveProperty(["jobs", NAME_OF_THE_WORKFLOW_AND_ITS_JOB, "name"]);
  });

  it("may read the contents of the repository and nothing more, and its job asks for no right of its own", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.values(workflow.jobs).map((job) => job.permissions)).toEqual([undefined]);
  });

  it("runs the install and those tests on macOS, and nothing else, with no condition and no way to fail unseen", () => {
    expect(workflow.document).toEqual({
      name: NAME_OF_THE_WORKFLOW_AND_ITS_JOB,
      on: workflow.on,
      permissions: workflow.permissions,
      jobs: {
        [NAME_OF_THE_WORKFLOW_AND_ITS_JOB]: {
          "runs-on": "macos-latest",
          "timeout-minutes": 10,
          steps: [
            {
              uses: expect.stringMatching(/^actions\/checkout@/),
              with: { "persist-credentials": false },
            },
            { uses: expect.stringMatching(/^pnpm\/action-setup@/) },
            {
              uses: expect.stringMatching(/^actions\/setup-node@/),
              with: { "node-version-file": ".nvmrc", cache: "pnpm" },
            },
            { run: "pnpm install --frozen-lockfile" },
            { run: TESTS_OF_THE_SANDBOX },
          ],
        },
      },
    });
  });

  it("pins each action to the commit and the version that the workflow verify pins it to", () => {
    const linesOfVerify = readTextOfWorkflow(WORKFLOW_PATH).split("\n");
    const linesThatPin = text.split("\n").filter((line) => line.includes("uses:"));

    expect(linesThatPin).toHaveLength(3);
    expect(linesThatPin.filter((line) => !linesOfVerify.includes(line))).toEqual([]);
  });

  it("never tells the tests that they are held in a sandbox already, which would let them be skipped", () => {
    expect(text).not.toContain("SANDBOX_RUNTIME");
  });
});
