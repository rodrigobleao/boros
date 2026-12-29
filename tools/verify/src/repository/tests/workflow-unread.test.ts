import { describe, expect, it } from "vitest";
import {
  CHECKOUT_STEP,
  findingsOf,
  ON_THE_TRUNK,
  ON_THE_TRUNK_AND_THE_CHECKS,
  pasted,
  rulesOf,
  WORKFLOW_PATH,
  workflowOf,
} from "../../testing/workflows.ts";
import { readWorkflow } from "../workflow-shape.ts";
import { filterMatchesBranch, runsOnUnreadWork } from "../workflows.ts";

const OUTSIDE_TEXT_RULE = "boros/workflow-outside-text";

function stepWith(run: string, env = ""): string {
  return `${CHECKOUT_STEP}      - run: ${run}\n${env}`;
}

function isRunOnUnreadWork(on: string): boolean {
  const read = readWorkflow(workflowOf({ on }));
  if (!("workflow" in read)) throw new Error(read.unreadable);
  return runsOnUnreadWork(read.workflow);
}

describe("a script of a workflow", () => {
  it("is refused when GitHub pastes into it a text that someone outside the repository chose", () => {
    const message = pasted("github.event.head_commit.message");
    const [finding] = findingsOf(workflowOf({ steps: stepWith(`echo "${message}"`) }));
    expect(finding?.rule).toBe(OUTSIDE_TEXT_RULE);
    expect(finding?.problem).toBe(
      `The job \`verify\` pastes \`${message}\` into a script, and GitHub does it before the shell reads it: whoever chose that text writes a command.`,
    );
    expect(finding?.fix).toBe(
      "Give the value to the step under `env:` and read it in the script as a variable, between double quotes.",
    );
    for (const expression of ["github.head_ref", "toJSON(github.event)", "github.event['issue']"]) {
      expect(rulesOf(workflowOf({ steps: stepWith(`echo ${pasted(expression)}`) }))).toEqual([
        OUTSIDE_TEXT_RULE,
      ]);
    }
  });

  it("may read such a text from a variable, and paste what nobody outside chose", () => {
    const env = `        env:\n          TITLE: ${pasted("github.event.pull_request.title")}\n`;
    expect(findingsOf(workflowOf({ steps: stepWith('echo "$TITLE"', env) }))).toEqual([]);
    const chosenInside = `echo ${pasted("github.event_name")} ${pasted("github.sha")} ${pasted("github.head_refs")}`;
    expect(findingsOf(workflowOf({ steps: stepWith(chosenInside) }))).toEqual([]);
    expect(findingsOf(workflowOf({ steps: stepWith(`echo ${pasted("env.TITLES")}`, env) }))).toEqual([]);
  });

  it("is refused when it pastes a variable that was filled from such a text, at any level", () => {
    const step = `        env:\n          TITLE: "${pasted("env.OTHER")} ${pasted("github.event.issue.title")}"\n`;
    const pastesTitle = stepWith(`echo ${pasted("env.OTHER")} ${pasted("env.TITLE")}`, step);
    expect(rulesOf(workflowOf({ steps: pastesTitle }))).toEqual([OUTSIDE_TEXT_RULE]);
    const job = `    env:\n      BRANCH: ${pasted("github.head_ref")}\n`;
    expect(rulesOf(workflowOf({ job, steps: stepWith(`echo ${pasted("env.BRANCH")}`) }))).toEqual([
      OUTSIDE_TEXT_RULE,
    ]);
    const top = `env:\n  BODY: ${pasted("github.event.comment.body")}\n`;
    expect(rulesOf(workflowOf({ top, steps: stepWith(`echo ${pasted("env.BODY")}`) }))).toEqual([
      OUTSIDE_TEXT_RULE,
    ]);
    const plain = "env:\n  BODY: 3\n";
    expect(rulesOf(workflowOf({ top: plain, steps: stepWith(`echo ${pasted("env.BODY")}`) }))).toEqual([]);
  });

  it("is also the shell of a step and the script, arguments, entry point and command of an action", () => {
    const body = pasted("github.event.issue.body");
    for (const input of ["script", "args", "entrypoint", "cmd"]) {
      const steps = `      - uses: ./.github/actions/run\n        with:\n          ${input}: echo ${body}\n`;
      expect(rulesOf(workflowOf({ steps }))).toEqual([OUTSIDE_TEXT_RULE]);
    }
    const shell = `      - run: pnpm verify\n        shell: bash ${body}\n`;
    expect(rulesOf(workflowOf({ steps: shell }))).toEqual([OUTSIDE_TEXT_RULE]);
    const other = `      - uses: ./.github/actions/run\n        with:\n          title: ${body}\n          args: 3\n`;
    expect(rulesOf(workflowOf({ steps: other }))).toEqual([]);
  });
});

describe("a job that calls another workflow", () => {
  it("has no steps of its own to read", () => {
    const text = `${ON_THE_TRUNK}permissions: {}\njobs:\n  call:\n    uses: ./.github/workflows/build.yml\n`;
    expect(findingsOf(text)).toEqual([]);
  });
});

describe("work that nobody has read", () => {
  const secretStep = `${CHECKOUT_STEP}      - run: pnpm publish\n        env:\n          NPM_TOKEN: ${pasted("secrets.NPM_TOKEN")}\n`;

  it("is what a push to a branch of boros's checks, any push, a pull request, or a caller runs on", () => {
    expect(isRunOnUnreadWork(ON_THE_TRUNK_AND_THE_CHECKS)).toBe(true);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [main]\n  workflow_call:\n")).toBe(true);
    expect(isRunOnUnreadWork("on: push\n")).toBe(true);
    expect(isRunOnUnreadWork("on: [pull_request]\n")).toBe(true);
    expect(isRunOnUnreadWork("on:\n  push:\n    tags: [v1]\n")).toBe(true);
    expect(isRunOnUnreadWork("on:\n  push:\n")).toBe(true);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: '**'\n")).toBe(true);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [boros/**]\n")).toBe(true);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [boros/*/a-stream]\n")).toBe(true);
  });

  it("is not what runs on the trunk alone, on a schedule, or when a person asks", () => {
    expect(isRunOnUnreadWork(ON_THE_TRUNK)).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [boros/*]\n")).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [boros.checks/**]\n")).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [checks/**]\n")).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [boros/checks]\n")).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [boros/checks/a-str.eam]\n")).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [main, '!boros/checks/**']\n")).toBe(false);
    expect(isRunOnUnreadWork("on:\n  push:\n    branches: [main, 3]\n")).toBe(false);
    expect(isRunOnUnreadWork('on:\n  schedule:\n    - cron: "17 6 * * 1"\n  workflow_dispatch:\n')).toBe(
      false,
    );
    expect(isRunOnUnreadWork("on: [workflow_dispatch]\n")).toBe(false);
  });

  it("gets no secret and no token of the repository", () => {
    const [finding] = findingsOf(workflowOf({ steps: secretStep }));
    expect(finding).toEqual({
      rule: "boros/workflow-secrets",
      where: WORKFLOW_PATH,
      problem: `The workflow runs on work that nobody has read yet, and hands it \`${pasted("secrets.NPM_TOKEN")}\`.`,
      fix: "Give it no secret: a step that needs one goes in a workflow that runs only on the trunk.",
    });
    const token = `${CHECKOUT_STEP}      - run: gh api x\n        env:\n          GH_TOKEN: ${pasted("github.token")}\n`;
    expect(rulesOf(workflowOf({ steps: token }))).toEqual(["boros/workflow-secrets"]);
    const twice = `${secretStep}      - run: pnpm publish\n        env:\n          NPM_TOKEN: ${pasted("secrets.NPM_TOKEN")}\n`;
    expect(rulesOf(workflowOf({ steps: twice }))).toEqual(["boros/workflow-secrets"]);
    const anyPush = "on:\n  push:\n  workflow_dispatch:\n";
    expect(rulesOf(workflowOf({ on: anyPush, steps: secretStep }))).toEqual(["boros/workflow-secrets"]);
  });

  it("may not sign in elsewhere as the repository", () => {
    const signs = "    permissions:\n      id-token: write\n";
    const [finding] = findingsOf(workflowOf({ job: signs }), { [WORKFLOW_PATH]: ["id-token"] });
    expect(finding?.rule).toBe("boros/workflow-secrets");
    expect(finding?.where).toBe(WORKFLOW_PATH);
    expect(finding?.problem).toBe(
      "The workflow runs on work that nobody has read yet, and lets it sign in elsewhere as this repository.",
    );
    expect(finding?.fix).toBe(
      "Take `id-token: write` away from it: a job that signs in elsewhere goes in a workflow that runs only on the trunk.",
    );
    const everything = findingsOf(workflowOf({ permissions: "permissions: write-all\n" }), {
      [WORKFLOW_PATH]: ["write-all"],
    });
    expect(everything.map((each) => each.rule)).toEqual(["boros/workflow-secrets"]);
    const both = findingsOf(workflowOf({ job: signs, steps: secretStep }), { [WORKFLOW_PATH]: ["id-token"] });
    expect(both).toHaveLength(2);
    expect(findingsOf(workflowOf({ job: "    permissions:\n      id-token: read\n" }))).toEqual([]);
  });

  it("is the only work where a secret or signing in elsewhere is refused", () => {
    expect(findingsOf(workflowOf({ on: ON_THE_TRUNK, steps: secretStep }))).toEqual([]);
    const signs = "    permissions:\n      id-token: write\n";
    expect(
      findingsOf(workflowOf({ on: ON_THE_TRUNK, job: signs }), { [WORKFLOW_PATH]: ["id-token"] }),
    ).toEqual([]);
  });

  it("and every other work never gets every secret of the repository at once", () => {
    const calls = "    uses: ./.github/workflows/publish.yml\n    secrets: inherit\n";
    const [finding] = findingsOf(workflowOf({ on: ON_THE_TRUNK, job: calls }));
    expect(finding?.rule).toBe("boros/workflow-secrets");
    expect(finding?.where).toBe(WORKFLOW_PATH);
    expect(finding?.problem).toBe(
      "The job `verify` hands every secret of the repository to the workflow it calls.",
    );
    expect(finding?.fix).toBe(
      "Name, one by one, the secrets that it needs, in a workflow that runs only on the trunk.",
    );
    expect(rulesOf(workflowOf({ job: calls }))).toEqual(["boros/workflow-secrets"]);
    const signs = "    permissions:\n      id-token: write\n";
    const signsToo = findingsOf(workflowOf({ job: `${calls}${signs}` }), { [WORKFLOW_PATH]: ["id-token"] });
    expect(signsToo.map((each) => each.problem)).toEqual([
      "The job `verify` hands every secret of the repository to the workflow it calls.",
      "The workflow runs on work that nobody has read yet, and lets it sign in elsewhere as this repository.",
    ]);
    const named = "    uses: ./.github/workflows/publish.yml\n    secrets:\n      one: x\n";
    expect(findingsOf(workflowOf({ on: ON_THE_TRUNK, job: named }))).toEqual([]);
  });
});

describe("a filter of branches", () => {
  it("reads a sign of a regular expression as itself", () => {
    expect(filterMatchesBranch("release/v1.2", "release/v1.2")).toBe(true);
    expect(filterMatchesBranch("release/v1.2", "release/v1x2")).toBe(false);
    expect(filterMatchesBranch("release/v1.*", "release/v1.2")).toBe(true);
  });
});
