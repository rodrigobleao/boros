import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { jobNamed, jobs, REPOSITORY_ROOT } from "../../testing/verify-workflow.ts";
import { pasted } from "../../testing/workflows.ts";

const ADAPTER_CONSTANTS_PATH = "packages/adapters/issues-github/src/constants.ts";
const OFFER_PATH = "packages/adapters/workspace-git/src/trunk/offer.ts";
const NAMES_THE_PUSHED_REF = /GITHUB_(?:REF|HEAD_REF|BASE_REF)|github\./;

const TREE = "a".repeat(40);
const OTHER_TREE = "b".repeat(40);
const COMMIT = "c".repeat(40);
const OTHER_COMMIT = "d".repeat(40);
const OWN_RUN = 90;

function earlierRun(
  told: Readonly<Record<string, unknown>> = {},
  tree: unknown = TREE,
  commit = OTHER_COMMIT,
) {
  return {
    id: 41,
    head_branch: "boros/checks/a-stream",
    head_sha: commit,
    event: "push",
    status: "completed",
    conclusion: "success",
    head_commit: { id: commit, tree_id: tree },
    ...told,
  };
}

function listOfRuns(...runs: readonly unknown[]): string {
  return JSON.stringify({ total_count: runs.length, workflow_runs: runs });
}

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

function runScriptOfJob(key: string, given: Readonly<Record<string, string>>, answer = "", exitCode = 0) {
  const folder = mkdtempSync(join(tmpdir(), "boros-verify-trunk-stands-"));
  folders.push(folder);
  const [asked, answered, output] = ["asked", "answered", "output"].map((name) => join(folder, name));
  if (asked === undefined || answered === undefined || output === undefined) throw new Error("No folder.");
  writeFileSync(answered, answer);
  const standIn = join(folder, "curl");
  writeFileSync(standIn, `#!/bin/sh\necho "$*" > "${asked}"\ncat "${answered}"\nexit ${exitCode}\n`);
  chmodSync(standIn, 0o755);
  const script = spawnSync("bash", ["-e", "-c", jobNamed(key).steps[0]?.run ?? "exit 99"], {
    env: {
      PATH: `${folder}:${process.env["PATH"]}`,
      RUNNER_TEMP: folder,
      GITHUB_OUTPUT: output,
      GITHUB_API_URL: "https://api.github.test",
      GITHUB_SERVER_URL: "https://github.test",
      GITHUB_REPOSITORY: "acme/shop",
      GITHUB_RUN_ID: String(OWN_RUN),
      GITHUB_SHA: COMMIT,
      ...given,
    },
    encoding: "utf8",
  });
  return {
    status: script.status,
    said: script.stdout,
    output: existsSync(output) ? readFileSync(output, "utf8") : "",
    asked: existsSync(asked) ? readFileSync(asked, "utf8") : "",
  };
}

function lookForEarlierRun(answer: string, exitCode = 0, tree = TREE) {
  return runScriptOfJob("earlier-run", { TREE: tree }, answer, exitCode);
}

describe("the jobs of the workflow, on a push whose tree may have passed already", () => {
  it("start with one that waits for nothing and is given the tree of the push, and no more of it", () => {
    const early = jobNamed("earlier-run");

    expect(early.needs).toBeUndefined();
    expect(early.outputs).toEqual({ run: pasted("steps.look.outputs.run") });
    expect(early.steps).toHaveLength(1);
    expect(early.steps[0]?.id).toBe("look");
    expect(early.steps[0]?.env).toEqual({ TREE: pasted("github.event.head_commit.tree_id") });
    expect(early.steps[0]?.run).not.toMatch(NAMES_THE_PUSHED_REF);
  });

  it("look for no run on the branch where boros asks about the trunk by itself, which would stand on the old answer", () => {
    const offer = readFileSync(join(REPOSITORY_ROOT, OFFER_PATH), "utf8");

    expect(offer).toContain('const OFFERED_PREFIX = "boros/checks/";\n');
    expect(offer).toContain(`const OFFERED_TRUNK_BRANCH = \`\${OFFERED_PREFIX}+trunk\`;\n`);
    expect(jobNamed("earlier-run").if).toBe(
      "github.ref == 'refs/heads/main' || (startsWith(github.ref, 'refs/heads/boros/checks/') && github.ref != 'refs/heads/boros/checks/+trunk')",
    );
  });

  it.each([
    ["verify", `verify part ${pasted("matrix.part")}`],
    ["pattern-scan", undefined],
  ])(
    "run %s only when no earlier run was found, and also where the early job was skipped",
    (key, listedName) => {
      expect(jobNamed(key).needs).toBe("earlier-run");
      expect(jobNamed(key).if).toBe(pasted("!cancelled() && needs.earlier-run.outputs.run == ''"));
      expect(jobNamed(key).name).toBe(listedName);
    },
  );

  it("scan for a key on every push, waiting for no other job", () => {
    expect(jobNamed("key-scan").needs).toBeUndefined();
    expect(jobNamed("key-scan").if).toBeUndefined();
  });

  it("are these and no other, so that a new one is said to judge the tree or not", () => {
    expect(Object.keys(jobs).sort()).toEqual([
      "earlier-run",
      "key-scan",
      "mutation",
      "mutation-shard",
      "pattern-scan",
      "stands-on-run",
      "static",
      "verify",
    ]);
  });

  it("say where the push stands in the name of one, with the words that boros reads", () => {
    const stands = jobNamed("stands-on-run");
    const constants = readFileSync(join(REPOSITORY_ROOT, ADAPTER_CONSTANTS_PATH), "utf8");

    expect(stands.name).toBe(`stands on run ${pasted("needs.earlier-run.outputs.run")}`);
    expect(constants).toContain('export const STANDS_ON_RUN_WORDS = "stands on run";\n');
    expect(stands.needs).toBe("earlier-run");
    expect(stands.if).toBe("needs.earlier-run.outputs.run != ''");
  });

  it("print the address of the run that the push stands on, and pass", () => {
    expect(jobNamed("stands-on-run").steps).toHaveLength(1);
    expect(jobNamed("stands-on-run").steps[0]?.env).toEqual({ RUN: pasted("needs.earlier-run.outputs.run") });
    expect(runScriptOfJob("stands-on-run", { RUN: "41" })).toMatchObject({
      status: 0,
      said: "This push stands on https://github.test/acme/shop/actions/runs/41, where its tree passed.\n",
    });
  });
});

describe("the look for an earlier run with the tree of the push", () => {
  it("finds the one that passed on a branch of checks, though its commit is another", () => {
    expect(lookForEarlierRun(listOfRuns(earlierRun({ id: 40 }, OTHER_TREE), earlierRun()))).toMatchObject({
      status: 0,
      output: "run=41\n",
      said: "The tree of this push passed in run 41, so this push stands on it.\n",
    });
  });

  it("does not take the same commit for the same tree", () => {
    expect(lookForEarlierRun(listOfRuns(earlierRun({}, OTHER_TREE, COMMIT)))).toMatchObject({
      status: 0,
      output: "",
      said: "None of the newest 100 runs had the tree of this push, so every job of this push runs.\n",
    });
  });

  it("finds the newest that passed, past those that did not", () => {
    const runs = [earlierRun({ id: 44, conclusion: "failure" }), earlierRun({ id: 43 }), earlierRun()];

    expect(lookForEarlierRun(listOfRuns(...runs))).toMatchObject({ status: 0, output: "run=43\n" });
  });

  it.each([
    ["failed", { conclusion: "failure" }, "ended as failure"],
    ["was cancelled", { conclusion: "cancelled" }, "ended as cancelled"],
    ["was skipped", { conclusion: "skipped" }, "ended as skipped"],
    ["has not ended", { status: "in_progress", conclusion: null }, "has not ended"],
    ["is of the trunk", { head_branch: "main" }, "is a run of the trunk itself"],
    ["is of another branch", { head_branch: "feature" }, "was not started by a push to a branch of checks"],
    [
      "is of a branch whose name only starts alike",
      { head_branch: "boros/checks-of-mine" },
      "was not started by a push to a branch of checks",
    ],
    ["is of no branch", { head_branch: null }, "was not started by a push to a branch of checks"],
    [
      "was not started by a push",
      { event: "workflow_dispatch" },
      "was not started by a push to a branch of checks",
    ],
  ])("has everything run when the run with that tree %s, and says so", (_, told, why) => {
    expect(lookForEarlierRun(listOfRuns(earlierRun(told)))).toMatchObject({
      status: 0,
      output: "",
      said: `No run with the tree of this push is one to stand on, so every job of this push runs:\nrun 41 ${why}\n`,
    });
  });

  it.each(["main", "boros/checks/a-stream"])(
    "says why of each run with that tree, and nothing of the run of %s it is part of",
    (branch) => {
      const own = earlierRun({ id: OWN_RUN, head_branch: branch, status: "in_progress", conclusion: null });
      const failed = earlierRun({ conclusion: "failure" });

      expect(lookForEarlierRun(listOfRuns(own, failed, earlierRun({ id: 40, conclusion: null }))).said).toBe(
        "No run with the tree of this push is one to stand on, so every job of this push runs:\nrun 41 ended as failure\nrun 40 has not ended\n",
      );
      expect(lookForEarlierRun(listOfRuns(own)).said).toBe(
        "None of the newest 100 runs had the tree of this push, so every job of this push runs.\n",
      );
    },
  );

  it.each([
    ["an empty list", listOfRuns()],
    ["a run whose commit GitHub does not know", listOfRuns(earlierRun({ head_commit: null }))],
  ])("has everything run on %s, as on a tree that nobody checked", (_, answer) => {
    expect(lookForEarlierRun(answer)).toMatchObject({
      status: 0,
      output: "",
      said: "None of the newest 100 runs had the tree of this push, so every job of this push runs.\n",
    });
  });

  it.each([
    ["an answer that says something else", '{"message":"Moved Permanently"}'],
    ["runs that are no list", JSON.stringify({ workflow_runs: { first: earlierRun() } })],
    ["a list with no name", JSON.stringify([earlierRun()])],
    ["a list of something else", listOfRuns("a run")],
    ["a page of the web", "<html></html>"],
    ["a list cut short", listOfRuns(earlierRun()).slice(0, -2)],
    ["an empty answer", ""],
  ])("has everything run on %s, which it cannot read", (_, answer) => {
    expect(lookForEarlierRun(answer)).toMatchObject({
      status: 0,
      output: "",
      said: "The list of earlier runs that GitHub gave could not be read, so every job of this push runs.\n",
    });
  });

  it("has everything run when the call fails, whatever came before it failed", () => {
    expect(lookForEarlierRun(listOfRuns(earlierRun()), 28)).toMatchObject({
      status: 0,
      output: "",
      said: "GitHub did not give the list of earlier runs, so every job of this push runs.\n",
    });
  });

  it("has everything run when the push names no tree, though a run names none either", () => {
    expect(lookForEarlierRun(listOfRuns(earlierRun({}, "")), 0, "")).toMatchObject({
      status: 0,
      output: "",
      asked: "",
      said: "The push does not say which tree it brings, so every job of this push runs.\n",
    });
  });

  it("asks for the runs of this same workflow, within a time limit and with no token", () => {
    expect(lookForEarlierRun(listOfRuns()).asked).toBe(
      "--silent --show-error --fail --max-time 20 --header Accept: application/vnd.github+json --header X-GitHub-Api-Version: 2022-11-28 https://api.github.test/repos/acme/shop/actions/workflows/verify.yml/runs?per_page=100\n",
    );
  });
});
