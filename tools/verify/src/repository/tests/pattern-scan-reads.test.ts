import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { jobNamed } from "../../testing/verify-workflow.ts";
import { pasted } from "../../testing/workflows.ts";

const TRUNK = "refs/heads/main";
const BRANCH = "refs/heads/boros/checks/hand-a-change";
const NO_COMMIT = "0".repeat(40);
const LINE_A_RULE_FINDS = "a line that a rule finds\n";
const SCANNER = [
  "#!/bin/sh",
  'while [ "$1" != "--json" ]; do shift; done',
  "shift",
  'printf "%s\\n" "$@" > "$RUNNER_TEMP/read"',
  `echo '{"results":[],"paths":{"scanned":["a file"]}}'`,
  'if grep -q "a line that a rule finds" "$@"; then exit 1; fi',
  "",
].join("\n");

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

function makeFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "boros-verify-pattern-scan-"));
  folders.push(folder);
  return folder;
}

function runGit(repository: string, ...gitArguments: string[]): string {
  const author = ["-c", "user.name=boros", "-c", "user.email=boros@example.com"];
  return execFileSync("git", [...author, ...gitArguments], {
    cwd: repository,
    env: { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
  }).trim();
}

function commitFiles(repository: string, files: Readonly<Record<string, string>>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), text);
  }
  runGit(repository, "add", "--all");
  runGit(repository, "commit", "--quiet", "-m", "feat: a change");
  return runGit(repository, "rev-parse", "HEAD");
}

function setTrunkOfRemote(repository: string, commit: string): void {
  runGit(repository, "update-ref", "refs/remotes/origin/main", commit);
}

function repositoryWithTrunk() {
  const repository = makeFolder();
  runGit(repository, "init", "--quiet");
  const trunk = commitFiles(repository, {
    "kept.ts": "kept\n",
    "gone.ts": "gone\n",
    "notes.md": "notes\n",
    ".github/semgrep/a-rule.ts": LINE_A_RULE_FINDS,
  });
  setTrunkOfRemote(repository, trunk);
  return { repository, trunk };
}

function scanPush(repository: string, push: Readonly<{ ref: string; before: string; commit: string }>) {
  const folder = makeFolder();
  writeFileSync(join(folder, "docker"), SCANNER);
  chmodSync(join(folder, "docker"), 0o755);
  runGit(repository, "checkout", "--quiet", "--detach", push.commit);
  const script = spawnSync("bash", ["-e", "-c", jobNamed("pattern-scan").steps.at(-1)?.run ?? "exit 99"], {
    cwd: repository,
    env: {
      PATH: `${folder}:${process.env["PATH"]}`,
      RUNNER_TEMP: folder,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GITHUB_REF: push.ref,
      GITHUB_SHA: push.commit,
      BEFORE: push.before,
    },
    encoding: "utf8",
  });
  const read = join(folder, "read");
  return {
    status: script.status,
    said: script.stdout,
    read: existsSync(read) ? readFileSync(read, "utf8").trim().split("\n").sort() : [],
  };
}

describe("the files that the pattern scan of a branch reads", () => {
  it("are those of every push to the branch, so a line an earlier push was refused for refuses the next", () => {
    const { repository } = repositoryWithTrunk();
    const first = commitFiles(repository, { "flagged.ts": LINE_A_RULE_FINDS });
    const second = commitFiles(repository, { "other.ts": "other\n" });

    expect(scanPush(repository, { ref: BRANCH, before: NO_COMMIT, commit: first })).toEqual({
      status: 1,
      said: "",
      read: ["flagged.ts"],
    });
    expect(scanPush(repository, { ref: BRANCH, before: first, commit: second })).toEqual({
      status: 1,
      said: "",
      read: ["flagged.ts", "other.ts"],
    });
  });

  it("are every file of code when the trunk already holds the commit, and not none", () => {
    const { repository, trunk } = repositoryWithTrunk();
    const commit = commitFiles(repository, { "flagged.ts": LINE_A_RULE_FINDS });
    setTrunkOfRemote(repository, commit);

    expect(scanPush(repository, { ref: BRANCH, before: trunk, commit })).toEqual({
      status: 1,
      said: "",
      read: ["flagged.ts", "gone.ts", "kept.ts"],
    });
  });

  it("are none that only the trunk changed since the branch left it, nor one taken out or not of code", () => {
    const { repository, trunk } = repositoryWithTrunk();
    setTrunkOfRemote(repository, commitFiles(repository, { "kept.ts": "changed by the trunk\n" }));
    runGit(repository, "checkout", "--quiet", "--detach", trunk);
    rmSync(join(repository, "gone.ts"));
    const files = { "a.ts": "a\n", "b.mjs": "b\n", "notes.md": "more\n", ".github/semgrep/b.ts": "b\n" };
    const commit = commitFiles(repository, files);

    expect(scanPush(repository, { ref: BRANCH, before: NO_COMMIT, commit })).toEqual({
      status: 0,
      said: "",
      read: ["a.ts", "b.mjs"],
    });
  });

  it("are said to be none, and the scan passes, when the branch changed no code", () => {
    const { repository } = repositoryWithTrunk();
    const commit = commitFiles(repository, { "notes.md": "more\n" });

    expect(scanPush(repository, { ref: BRANCH, before: NO_COMMIT, commit })).toEqual({
      status: 0,
      said: "No file of code changed, so the pattern scanner had nothing to read.\n",
      read: [],
    });
  });

  it("are not taken for none when git cannot compare the branch with the trunk: the scan fails", () => {
    const { repository } = repositoryWithTrunk();
    const commit = commitFiles(repository, { "flagged.ts": LINE_A_RULE_FINDS });
    runGit(repository, "update-ref", "-d", "refs/remotes/origin/main");

    const scan = scanPush(repository, { ref: BRANCH, before: NO_COMMIT, commit });
    expect(scan.status).not.toBe(0);
    expect(scan).toMatchObject({ said: "", read: [] });
  });
});

describe("the files that the pattern scan of the trunk reads", () => {
  it("are those that the push changed, as the event gives its earlier commit", () => {
    const { repository, trunk } = repositoryWithTrunk();
    const before = commitFiles(repository, { "entered-before.ts": "before\n" });
    const commit = commitFiles(repository, { "entered.ts": "entered\n" });
    setTrunkOfRemote(repository, commit);

    expect(jobNamed("pattern-scan").steps.at(-1)?.env).toEqual({ BEFORE: pasted("github.event.before") });
    expect(scanPush(repository, { ref: TRUNK, before, commit }).read).toEqual(["entered.ts"]);
    expect(scanPush(repository, { ref: TRUNK, before: trunk, commit }).read).toEqual([
      "entered-before.ts",
      "entered.ts",
    ]);
  });

  it("are every file of code when the push has no earlier commit here", () => {
    const { repository, trunk } = repositoryWithTrunk();

    expect(scanPush(repository, { ref: TRUNK, before: NO_COMMIT, commit: trunk })).toEqual({
      status: 0,
      said: "",
      read: ["gone.ts", "kept.ts"],
    });
  });
});
