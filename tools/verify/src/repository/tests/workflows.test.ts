import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKOUT, findingsOf, rulesOf, WORKFLOW_PATH, workflowOf } from "../../testing/workflows.ts";
import { workflowFindings } from "../workflows.ts";

describe("the check of the workflows", () => {
  it("passes a workflow that names its actions by commit, only reads, and keeps no token", () => {
    expect(findingsOf(workflowOf({}))).toEqual([]);
  });

  it("passes the workflows of this repository", () => {
    const root = join(import.meta.dirname, "../../../../..");
    for (const name of ["verify.yml", "dependencies.yml"]) {
      const path = `.github/workflows/${name}`;
      expect(workflowFindings({ path, text: readFileSync(join(root, path), "utf8") })).toEqual([]);
    }
  });

  it("says where the finding is, and how to mend it", () => {
    const [finding] = findingsOf(workflowOf({ steps: "      - uses: actions/setup-node@v7\n" }));
    expect(finding).toEqual({
      rule: "boros/workflow-pin",
      where: WORKFLOW_PATH,
      problem:
        "`actions/setup-node@v7` is not named by a commit. A tag or a branch can be moved to other code.",
      fix: "Write the whole commit after the @, and the version in a comment after it, as in `uses: owner/action@<40 hex digits> # v1.2.3`. An image is named by its digest, `@sha256:...`.",
    });
  });

  it("refuses a text that is not a workflow, and says what it could not read", () => {
    const [notYaml] = findingsOf("on: [push\n");
    expect(notYaml?.rule).toBe("boros/workflow-shape");
    expect(notYaml?.where).toBe(WORKFLOW_PATH);
    expect(notYaml?.problem).toContain("The check cannot read the workflow: YAMLParseError");
    expect(notYaml?.fix).toBe(
      "Write it as GitHub documents a workflow: `on`, `permissions` and `jobs` at its top.",
    );
    expect(findingsOf("just a line\n")[0]?.problem).toContain("workflow: the top level: ");
    expect(findingsOf("on: push\npermissions: {}\n")[0]?.problem).toContain("workflow: jobs: Invalid input");
    expect(
      findingsOf("on: push\njobs:\n  build:\n    permissions:\n      contents: lots\n")[0]?.problem,
    ).toBe("The check cannot read the workflow: jobs.build.permissions: Invalid input");
    const [both] = findingsOf("permissions: {}\n");
    expect(both?.problem).toMatch(
      /^The check cannot read the workflow: on: Invalid input[^;]*; jobs: Invalid input/,
    );
  });
});

describe("an action of a workflow", () => {
  it("is refused when named by a tag or a branch, in a step or as a job", () => {
    const steps = "      - uses: actions/setup-node@main\n";
    const job = "    uses: owner/repository/.github/workflows/build.yml@v2\n";
    const problems = findingsOf(workflowOf({ steps, job })).map((finding) => finding.problem);
    expect(problems).toEqual([
      "`owner/repository/.github/workflows/build.yml@v2` is not named by a commit. A tag or a branch can be moved to other code.",
      "`actions/setup-node@main` is not named by a commit. A tag or a branch can be moved to other code.",
    ]);
  });

  it("is refused when the commit is cut short, or written after something else", () => {
    expect(rulesOf(workflowOf({ steps: "      - uses: actions/setup-node@3d3c42e5\n" }))).toEqual([
      "boros/workflow-pin",
    ]);
    const after = `      - uses: ${CHECKOUT}x\n        with:\n          persist-credentials: false\n`;
    expect(rulesOf(workflowOf({ steps: after }))).toEqual(["boros/workflow-pin"]);
  });

  it("may be one of the repository itself", () => {
    expect(findingsOf(workflowOf({ steps: "      - uses: ./.github/actions/setup\n" }))).toEqual([]);
  });

  it("that is an image is named by its digest, and not by a commit or a tag", () => {
    const digest = `docker://busybox@sha256:${"5b".repeat(32)}`;
    expect(findingsOf(workflowOf({ steps: `      - uses: ${digest}\n` }))).toEqual([]);
    const longer = `${digest}0`;
    expect(rulesOf(workflowOf({ steps: `      - uses: ${longer}\n` }))).toEqual(["boros/workflow-pin"]);
    const byCommit = `docker://busybox@${"5b".repeat(20)}`;
    expect(rulesOf(workflowOf({ steps: `      - uses: ${byCommit}\n` }))).toEqual(["boros/workflow-pin"]);
    expect(rulesOf(workflowOf({ steps: "      - uses: docker://busybox:1.37.0\n" }))).toEqual([
      "boros/workflow-pin",
    ]);
  });
});

describe("the permissions of a workflow", () => {
  it("are refused when the workflow declares none", () => {
    const [finding] = findingsOf(workflowOf({ permissions: "" }));
    expect(finding?.rule).toBe("boros/workflow-permissions");
    expect(finding?.problem).toBe(
      "The workflow declares no permissions, so its jobs get what the repository grants by default.",
    );
    expect(finding?.fix).toBe("Write `permissions:` with `contents: read` at its top.");
  });

  it("refuse a write at the top or in a job, once for each scope", () => {
    const permissions = "permissions:\n  contents: write\n  checks: read\n";
    const job = "    permissions:\n      contents: write\n      pull-requests: write\n";
    const findings = findingsOf(workflowOf({ permissions, job }));
    expect(findings.map((finding) => finding.problem)).toEqual([
      "The workflow may write `contents`. A workflow of this repository only reads.",
      "The workflow may write `pull-requests`. A workflow of this repository only reads.",
    ]);
    expect(findings[0]).toEqual({
      rule: "boros/workflow-permissions",
      where: WORKFLOW_PATH,
      problem: "The workflow may write `contents`. A workflow of this repository only reads.",
      fix: "Take the write away. If this workflow must write, name the scope for it in `WRITES_ALLOWED_TO_WORKFLOWS`, in tools/verify/src/repository/workflows.ts, where a person reads the change.",
    });
  });

  it("refuse every scope at once, and pass a workflow that may only read all", () => {
    expect(findingsOf(workflowOf({ permissions: "permissions: write-all\n" }))[0]?.problem).toBe(
      "The workflow may write `write-all`. A workflow of this repository only reads.",
    );
    expect(findingsOf(workflowOf({ permissions: "permissions: read-all\n" }))).toEqual([]);
    expect(findingsOf(workflowOf({ permissions: "permissions: {}\n" }))).toEqual([]);
    expect(
      findingsOf(workflowOf({ permissions: "permissions:\n  contents: read\n  packages: none\n" })),
    ).toEqual([]);
  });

  it("let a workflow write what the list of the check names for it, and nothing more", () => {
    const permissions = "permissions:\n  contents: write\n  issues: write\n";
    const allowed = { [WORKFLOW_PATH]: ["contents"] };
    expect(findingsOf(workflowOf({ permissions }), allowed).map((finding) => finding.problem)).toEqual([
      "The workflow may write `issues`. A workflow of this repository only reads.",
    ]);
    expect(findingsOf(workflowOf({ permissions }), { "other.yml": ["contents", "issues"] })).toHaveLength(2);
  });
});

describe("what starts a workflow", () => {
  it("is refused when someone outside the repository can cause it", () => {
    for (const event of [
      "pull_request_target",
      "workflow_run",
      "issue_comment",
      "issues",
      "repository_dispatch",
    ]) {
      const [finding] = findingsOf(workflowOf({ on: `on: ${event}\n` }));
      expect(finding?.rule).toBe("boros/workflow-trigger");
      expect(finding?.problem).toBe(
        `\`${event}\` starts the workflow on what someone outside the repository wrote or did, with the rights of the repository.`,
      );
      expect(finding?.fix).toBe(
        "Start it on `push` or `workflow_dispatch`, which only people of the repository cause.",
      );
    }
    const comments = [
      "pull_request_review",
      "pull_request_review_comment",
      "discussion",
      "discussion_comment",
    ];
    expect(rulesOf(workflowOf({ on: `on: [${comments.join(", ")}]\n` }))).toHaveLength(comments.length);
  });

  it("is read in each of the three ways a workflow names its events", () => {
    expect(rulesOf(workflowOf({ on: "on: [push, issues]\n" }))).toEqual(["boros/workflow-trigger"]);
    expect(rulesOf(workflowOf({ on: "on:\n  issues:\n    types: [opened]\n" }))).toEqual([
      "boros/workflow-trigger",
    ]);
    expect(rulesOf(workflowOf({ on: "on: workflow_dispatch\n" }))).toEqual([]);
    expect(rulesOf(workflowOf({ on: "on: [workflow_dispatch, 3]\n" }))).toEqual(["boros/workflow-shape"]);
    expect(rulesOf(workflowOf({ on: "on: 3\n" }))).toEqual(["boros/workflow-shape"]);
  });
});

describe("a checkout", () => {
  it("is refused when it keeps the token of the job, and passes when told not to", () => {
    const kept = `      - uses: ${CHECKOUT}\n`;
    const [finding] = findingsOf(workflowOf({ steps: kept }));
    expect(finding).toEqual({
      rule: "boros/workflow-checkout-credentials",
      where: WORKFLOW_PATH,
      problem:
        "A checkout of the job `verify` keeps the token of the job in the repository it makes, where the code that the job runs next can read it.",
      fix: "Write `persist-credentials: false` under `with:` of that checkout.",
    });
    const told = `      - uses: ${CHECKOUT}\n        with:\n          persist-credentials: true\n`;
    expect(rulesOf(workflowOf({ steps: told }))).toEqual(["boros/workflow-checkout-credentials"]);
    const quoted = `      - uses: ${CHECKOUT}\n        with:\n          persist-credentials: "false"\n`;
    expect(rulesOf(workflowOf({ steps: quoted }))).toEqual([]);
  });

  it("is only a step of the action of checkout", () => {
    const other = "      - uses: ./actions/checkout@v1\n      - run: git clone x\n";
    expect(findingsOf(workflowOf({ steps: other }))).toEqual([]);
  });
});
