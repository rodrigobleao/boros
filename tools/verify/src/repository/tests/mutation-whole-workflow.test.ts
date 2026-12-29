import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { eventsThatStartWorkflow, readWorkflow, type Workflow } from "../workflow-shape.ts";
import { runsOnUnreadWork } from "../workflows.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "../../../../..");
const MUTATION_WHOLE_PATH = ".github/workflows/mutation-whole.yml";

function readMutationWholeWorkflow(): Workflow {
  const read = readWorkflow(readFileSync(join(REPOSITORY_ROOT, MUTATION_WHOLE_PATH), "utf8"));
  if (!("workflow" in read)) throw new Error(read.unreadable);
  return read.workflow;
}

describe("the workflow that measures whole packages", () => {
  it("runs no step on a pull request: only the week and a person start it", () => {
    const workflow = readMutationWholeWorkflow();
    expect(eventsThatStartWorkflow(workflow).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(runsOnUnreadWork(workflow)).toBe(false);
  });
});
