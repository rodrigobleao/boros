import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { SandboxPolicy } from "../sandbox/policy";
import { Instructions } from "../sessions/instructions";
import { SessionManager } from "../sessions/manager";
import { SettingsStore } from "../settings/store";
import { type ChecksRunner, runEval, sandboxedChecks, writeInside } from "./run";
import { EvalStore } from "./store";

const brain = join(import.meta.dirname, "../../../../brain");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

const DONE = '```boros-report\n{"status": "done", "summary": "implemented"}\n```';
/** The checks: the feature file exists, and the hidden test (when copied in) finds the answer in it. */
const CHECKS = "test -f src/feature.txt && { test ! -f test/hidden.sh || sh test/hidden.sh; }";

/**
 * The checks without Seatbelt: sandbox-exec cannot run inside the agent sandbox the tests run in. The policy the
 * checks would get is kept for the assertions.
 */
function plainChecks(policies: SandboxPolicy[] = []): ChecksRunner {
  return async ({ cwd, command, policy }) => {
    policies.push(policy);
    const r = await execa("sh", ["-c", command], { cwd, reject: false, all: true });
    return { ok: r.exitCode === 0, output: r.all ?? "" };
  };
}

function setup(opts: { script?: FakeScript; checks?: ChecksRunner; k?: number } = {}) {
  const root = tempDir("evals");
  // The project's repository: the base commit, then the card's real merge (which must stay out of reach).
  const repo = join(root, "app");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# app\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  const base = git(repo, "rev-parse", "HEAD");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/feature.txt"), "the real answer\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "feat(APP-1): the real merge");
  const merge = git(repo, "rev-parse", "HEAD");

  const evals = join(root, "boros-evals");
  const writeCase = (id: string, extra: Record<string, unknown> = {}) => {
    mkdirSync(join(evals, "cases", id), { recursive: true });
    writeFileSync(
      join(evals, "cases", id, "case.yaml"),
      YAML.stringify({
        id,
        project: "app",
        repo,
        base,
        title: "Write the answer",
        description: "Put the answer in src/feature.txt.",
        acceptance: ["src/feature.txt holds the answer"],
        hiddenTests: [{ path: "test/hidden.sh", content: "grep -q answer src/feature.txt\n" }],
        expectedFiles: ["src/**"],
        checks: CHECKS,
        ...extra,
      }),
    );
  };

  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings/settings.yaml"),
    changelogFile: join(root, "settings/changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: { fang: [{ runtime: "fake", tier: "standard" }] },
    evals: { dir: evals, k: opts.k ?? 3 },
  });
  const fake = new FakeAdapter(
    opts.script ?? { writes: { "src/feature.txt": "my answer\n" }, replies: [DONE, DONE, DONE] },
  );
  const db = new Db(":memory:");
  const instructions = new Instructions(brain);
  const tempRoot = join(root, "session-tmp");
  const sessions = new SessionManager({
    db,
    hub: new Hub(),
    settings,
    adapters: { fake },
    transcriptsDir: join(root, "home/transcripts"),
    usage: { onRateLimit: () => {} },
    isolated: () => true,
    brainVersion: instructions.version(),
    tempRoot,
  });
  const store = new EvalStore(db);
  const workRoot = join(root, "work");
  mkdirSync(workRoot);
  const storesDir = join(root, "home/stores");
  const deps = {
    sessions,
    settings,
    instructions,
    store,
    workRoot,
    storesDir,
    checks: opts.checks ?? plainChecks(),
  };
  return {
    root,
    repo,
    base,
    merge,
    evals,
    writeCase,
    fake,
    db,
    store,
    deps,
    tempRoot,
    workRoot,
    instructions,
  };
}

describe("running an eval case", () => {
  it("runs a fang with the brain's fang instructions in a detached worktree at the base commit", async () => {
    let seen: { head: string; detached: string; all: string } | null = null;
    const t = setup({
      k: 1,
      script: {
        writes: { "src/feature.txt": "my answer\n" },
        respond: (o) => {
          seen = {
            head: git(o.cwd, "rev-parse", "HEAD"),
            detached: git(o.cwd, "rev-parse", "--abbrev-ref", "HEAD"),
            all: git(o.cwd, "log", "--all", "--format=%H"),
          };
          return DONE;
        },
      },
    });
    t.writeCase("APP-1");
    await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    const opts = t.fake.sessions[0];
    expect(opts?.level).toBe("executor");
    expect(opts?.instructions).toContain(t.instructions.fang("").trim());
    expect(opts?.instructions).toContain("## Card APP-1: Write the answer");
    expect(opts?.instructions).not.toContain("grep -q answer");
    expect(seen).toEqual({ head: t.base, detached: "HEAD", all: t.base });
    expect(seen && (seen as { all: string }).all).not.toContain(t.merge);
  });

  it("denies the eval suite to the fang's sandbox", async () => {
    const t = setup({ k: 1 });
    t.writeCase("APP-1");
    await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    const sandbox = t.fake.sessions[0]?.sandbox;
    expect(sandbox?.deniedReads).toContain(t.evals);
    expect(sandbox?.writable.some((w) => w.startsWith(t.evals))).toBe(false);
  });

  it("hides the case's source repository, its git folder and the given folders from the fang", async () => {
    const t = setup({ k: 1 });
    t.writeCase("APP-1");
    const worktrees = join(t.root, "worktrees");
    await runEval({ ...t.deps, hiddenDirs: [worktrees] }, { selection: { kind: "full" }, tuning: false });
    const denied = t.fake.sessions[0]?.sandbox.deniedReads ?? [];
    expect(denied).toEqual(
      expect.arrayContaining([t.repo, realpathSync(t.repo), realpathSync(join(t.repo, ".git")), worktrees]),
    );
  });

  it("runs the checks in the fang's sandbox: the worktree and its temp folder only, nothing of the suite or the source", async () => {
    const policies: SandboxPolicy[] = [];
    const t = setup({ k: 1, checks: plainChecks(policies) });
    t.writeCase("APP-1");
    await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(policies).toHaveLength(2);
    const policy = policies[0];
    expect(policy?.writable[0]).toMatch(/boros-eval-APP-1-.*\/work$/);
    expect(policy?.writable.some((w) => w.endsWith("/tmp") && w.includes("boros-eval-APP-1-"))).toBe(true);
    expect(policy?.writable.some((w) => w.startsWith(t.evals) || w.startsWith(t.repo))).toBe(false);
    expect(policy?.deniedReads).toEqual(expect.arrayContaining([t.evals, t.repo, realpathSync(t.repo)]));
  });

  it("refuses to run without sandbox-exec to sandbox the checks", async () => {
    const t = setup({ k: 1 });
    t.writeCase("APP-1");
    const { checks: _, ...deps } = t.deps;
    await expect(
      runEval(
        { ...deps, sandboxExec: join(t.root, "no-sandbox-exec") },
        { selection: { kind: "full" }, tuning: false },
      ),
    ).rejects.toThrow(/sandbox-exec/);
    expect(t.fake.sessions).toHaveLength(0);
  });

  it("removes the worktree and the session's temporary folder afterwards", async () => {
    const t = setup({ k: 1 });
    t.writeCase("APP-1");
    await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(readdirSync(t.workRoot)).toEqual([]);
    expect(existsSync(t.tempRoot) ? readdirSync(t.tempRoot) : []).toEqual([]);
    expect(git(t.repo, "worktree", "list")).not.toContain("boros-eval");
  });

  it("passes an attempt whose checks and hidden tests pass within the expected files", async () => {
    const t = setup({ k: 1 });
    t.writeCase("APP-1");
    const r = await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(r.cases[0]?.attempts[0]).toMatchObject({
      passed: true,
      checksPassed: true,
      hiddenPassed: true,
      changedFiles: ["src/feature.txt"],
      unexpectedFiles: [],
      reportStatus: "done",
      error: null,
    });
    expect(r.cases[0]?.attempts[0]?.tokens).toBeGreaterThan(0);
  });

  it("copies the hidden tests in only after the fang ends", async () => {
    const calls: Array<{ hidden: boolean }> = [];
    let hiddenDuringFang = true;
    const t = setup({
      k: 1,
      script: {
        writes: { "src/feature.txt": "my answer\n" },
        respond: (o) => {
          hiddenDuringFang = existsSync(join(o.cwd, "test/hidden.sh"));
          return DONE;
        },
      },
      checks: async (a) => {
        calls.push({ hidden: existsSync(join(a.cwd, "test/hidden.sh")) });
        return { ok: true, output: "" };
      },
    });
    t.writeCase("APP-1");
    await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(hiddenDuringFang).toBe(false);
    expect(calls).toEqual([{ hidden: false }, { hidden: true }]);
  });

  it("fails an attempt whose hidden tests fail", async () => {
    const t = setup({ k: 1, script: { writes: { "src/feature.txt": "nothing\n" }, replies: [DONE] } });
    t.writeCase("APP-1");
    const r = await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(r.cases[0]?.attempts[0]).toMatchObject({ passed: false, checksPassed: true, hiddenPassed: false });
  });

  it("fails an attempt whose checks fail", async () => {
    const t = setup({ k: 1, script: { writes: { "notes.txt": "x" }, replies: [DONE] } });
    t.writeCase("APP-1");
    const r = await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(r.cases[0]?.attempts[0]).toMatchObject({
      passed: false,
      checksPassed: false,
      hiddenPassed: false,
    });
  });

  it("fails an attempt that changes a file outside the expected set", async () => {
    const t = setup({
      k: 1,
      script: { writes: { "src/feature.txt": "my answer\n", "README.md": "changed\n" }, replies: [DONE] },
    });
    t.writeCase("APP-1");
    const r = await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(r.cases[0]?.attempts[0]).toMatchObject({
      passed: false,
      checksPassed: true,
      hiddenPassed: true,
      unexpectedFiles: ["README.md"],
    });
  });

  it("never writes a hidden test through a link the fang planted", async () => {
    const t = setup({ k: 1 });
    const outside = join(t.root, "outside");
    mkdirSync(outside);
    t.writeCase("APP-1");
    const fake = t.fake;
    const start = fake.start.bind(fake);
    fake.start = (o) => {
      const s = start(o);
      const send = s.send;
      s.send = (text) => {
        execFileSync("ln", ["-s", outside, join(o.cwd, "test")]);
        send(text);
      };
      return s;
    };
    const r = await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(readdirSync(outside)).toEqual([]);
    expect(r.cases[0]?.attempts[0]?.passed).toBe(false);
    expect(r.cases[0]?.attempts[0]?.error).toMatch(/outside the worktree/);
  });
});

describe("running a suite", () => {
  it("runs each case k times and stores pass@1 and pass^k per case and per suite", async () => {
    let attempt = 0;
    const t = setup({
      // The second case's second attempt writes a wrong answer: pass@1 stays 1, pass^k drops to 0.
      script: {
        respond: () => {
          attempt++;
          return DONE;
        },
      },
      checks: async () => ({ ok: attempt !== 5, output: "" }),
    });
    t.writeCase("APP-1");
    t.writeCase("APP-2");
    const r = await runEval(t.deps, { selection: { kind: "full" }, tuning: false });
    expect(t.fake.sessions).toHaveLength(6);
    expect(r.cases.map((c) => [c.id, c.attempts.length, c.passAt1, c.passHatK])).toEqual([
      ["APP-1", 3, 1, 1],
      ["APP-2", 3, 1, 0],
    ]);
    expect([r.passAt1, r.passHatK]).toEqual([1, 0.5]);
    expect(t.store.runs()).toEqual([
      {
        id: r.runId,
        selection: "full",
        tuning: false,
        brainVersion: t.instructions.version(),
        runtime: "fake",
        model: expect.any(String),
        k: 3,
        passAt1: 1,
        passHatK: 0.5,
      },
    ]);
    expect(t.store.caseResults(r.runId)).toEqual([
      { id: "APP-1", passAt1: 1, passHatK: 1, attempts: 3 },
      { id: "APP-2", passAt1: 1, passHatK: 0, attempts: 3 },
    ]);
  });

  it("skips hold-out cases in a tuning run", async () => {
    const t = setup({ k: 1 });
    t.writeCase("APP-1", { smoke: true });
    t.writeCase("APP-2", { smoke: true, holdout: true });
    t.writeCase("APP-3");
    const r = await runEval(t.deps, { selection: { kind: "smoke" }, tuning: true });
    expect(r.cases.map((c) => c.id)).toEqual(["APP-1"]);
  });

  it("creates the eval suite's repository when it does not exist", async () => {
    const t = setup({ k: 1 });
    await expect(runEval(t.deps, { selection: { kind: "full" }, tuning: false })).rejects.toThrow(
      /no eval case/,
    );
    expect(existsSync(join(t.evals, ".git"))).toBe(true);
    expect(readFileSync(join(t.evals, "README.md"), "utf8")).toContain("boros-evals");
  });
});

describe("sandboxed checks", () => {
  it("run the command under sandbox-exec with the policy's profile and none of the heart's secrets", async () => {
    const root = tempDir("evals-seatbelt");
    // A stand-in for sandbox-exec that records its profile and runs the command (Seatbelt cannot nest in tests).
    const launcher = join(root, "sandbox-exec");
    writeFileSync(launcher, `#!/bin/sh\nprintf '%s' "$2" > "${root}/profile"\nshift 2\nexec "$@"\n`, {
      mode: 0o755,
    });
    process.env.BOROS_TEST_SECRET = "secret";
    try {
      const policy: SandboxPolicy = {
        writable: [root],
        readable: [root],
        deniedReads: ["/denied"],
        allowedDomains: [],
        allowedCommands: [],
        allowCommands: true,
        env: { TMPDIR: root },
      };
      const r = await sandboxedChecks(launcher)({
        cwd: root,
        command: `test -z "$BOROS_TEST_SECRET" && test "$TMPDIR" = "${root}"`,
        policy,
      });
      expect(r.ok).toBe(true);
      const profile = readFileSync(join(root, "profile"), "utf8");
      expect(profile).toContain('(deny file-read* file-write* (subpath "/denied"))');
      expect(profile).toContain(`(subpath "${root}")`);
    } finally {
      delete process.env.BOROS_TEST_SECRET;
    }
  });
});

describe("writing a hidden test", () => {
  it("creates nothing through a link planted deeper in its path", () => {
    const root = tempDir("evals-write");
    const work = join(root, "work");
    const outside = join(root, "outside");
    mkdirSync(work);
    mkdirSync(outside);
    execFileSync("ln", ["-s", outside, join(work, "test")]);
    expect(() => writeInside(work, "test/sub/x.ts", "x")).toThrow(/outside the worktree/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("creates the missing folders inside the worktree", () => {
    const work = tempDir("evals-write");
    writeInside(work, "a/b/c.ts", "c");
    expect(readFileSync(join(work, "a/b/c.ts"), "utf8")).toBe("c");
  });
});
