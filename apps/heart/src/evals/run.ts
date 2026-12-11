import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { execa } from "execa";
import picomatch from "picomatch";
import { Git } from "../git";
import { expandHome } from "../paths";
import { buildPolicy, type SandboxPolicy, seatbeltProfile } from "../sandbox/policy";
import type { Instructions } from "../sessions/instructions";
import type { SessionManager } from "../sessions/manager";
import { parseFangReport } from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";
import { type EvalCase, type EvalSelection, loadCases, selectCases } from "./case";
import { ensureEvalsDir } from "./repo";
import type { AttemptResult, CaseResult, EvalStore, SuiteResult } from "./store";

/** Runs the project's checks in a worktree, inside the attempt's sandbox; resolves whether they passed. */
export type ChecksRunner = (args: {
  cwd: string;
  command: string;
  /** The attempt's sandbox: the agent wrote the code the checks run. */
  policy: SandboxPolicy;
}) => Promise<{ ok: boolean; output: string; timedOut?: boolean }>;

/** macOS's Seatbelt launcher: eval runs refuse to start without it. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** How long one run of the checks may take; generous, as a project's whole suite is slow on a loaded machine. */
export const CHECKS_TIMEOUT_MS = 60 * 60_000;

/**
 * The checks as a shell command under `sandbox-exec`, with the attempt's policy as its profile: they run code and
 * tests an agent wrote, so they never see the eval suite, the source repository or the user's secrets. Only the
 * policy's variables, PATH, HOME and LANG reach the command (no token from the heart's environment). A command
 * still running after `timeoutMs` is killed with everything it started, and fails.
 */
export function sandboxedChecks(
  sandboxExec: string = SANDBOX_EXEC,
  timeoutMs: number = CHECKS_TIMEOUT_MS,
): ChecksRunner {
  return async ({ cwd, command, policy }) => {
    const env: Record<string, string> = { CI: "1" };
    for (const name of ["PATH", "HOME", "LANG"]) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    const r = await execa(sandboxExec, ["-p", seatbeltProfile(policy), "/bin/sh", "-c", command], {
      cwd,
      reject: false,
      all: true,
      extendEnv: false,
      env: { ...env, ...policy.env },
      timeout: timeoutMs,
      // The command's own processes hold its output open: killing only the shell would still hang.
      killDescendants: true,
    });
    const output = r.all ?? "";
    if (!r.timedOut) return { ok: r.exitCode === 0, output };
    const note = `checks timed out after ${timeoutMs} ms: ${command}`;
    return { ok: false, output: `${output}\n${note}`, timedOut: true };
  };
}

export interface EvalDeps {
  sessions: SessionManager;
  settings: SettingsStore;
  instructions: Instructions;
  store: EvalStore;
  /** Where each attempt gets its temporary folder (repository copy, worktree, temp); the system's by default. */
  workRoot?: string;
  /** Root of the per-project package caches the checks may write (~/.boros/stores). */
  storesDir: string;
  /** How the checks run; sandboxed with sandbox-exec by default. */
  checks?: ChecksRunner;
  /** Where sandbox-exec is (tests). */
  sandboxExec?: string;
  /**
   * Other folders holding later versions of the cases' code that no attempt may read (boros's card worktrees). The
   * case's own repository and its git folder are always hidden.
   */
  hiddenDirs?: string[];
  now?: () => Date;
  log?: (line: string) => void;
}

export interface EvalRunOptions {
  selection: EvalSelection;
  /** A tuning run never runs the hold-out cases. */
  tuning: boolean;
}

const FIRST_MESSAGE = "Implement this card now. Finish with the boros-report block.";

/** Fraction of 0/1 values that are 1; 0 for none. */
function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/** pass@1 (the first attempt passed) and pass^k (all k passed) of one case's attempts. */
export function caseScores(attempts: Pick<AttemptResult, "passed">[]): { passAt1: number; passHatK: number } {
  return {
    passAt1: attempts[0]?.passed ? 1 : 0,
    passHatK: attempts.length > 0 && attempts.every((a) => a.passed) ? 1 : 0,
  };
}

/** What the fang is told about a case: the same shape as a real card's brief, without any hidden test. */
export function evalBrief(c: EvalCase): string {
  const scope = c.writeScope ?? c.expectedFiles;
  return [
    `## Card ${c.id}: ${c.title}`,
    `- Project: ${c.project} · Risk: ${c.risk}`,
    `- Write scope: ${scope.join(", ")}`,
    c.description.trim() ? `\n### Description\n${c.description.trim()}` : "",
    "\n### Acceptance criteria",
    ...c.acceptance.map((a) => `- ${a}`),
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/**
 * Run a selection of the eval suite (ADR 0034): every case k times (setting evals.k), each attempt by a fang with the
 * current brain's instructions in a temporary detached worktree at the case's base commit, with no GitHub backend.
 * pass@1 and pass^k are stored per case and per suite with the brain version and the runtime and model.
 */
export async function runEval(deps: EvalDeps, opts: EvalRunOptions): Promise<SuiteResult> {
  const now = deps.now ?? (() => new Date());
  const settings = deps.settings.get();
  if (!deps.checks) {
    const sandboxExec = deps.sandboxExec ?? SANDBOX_EXEC;
    if (platform() !== "darwin" || !existsSync(sandboxExec))
      throw new Error(
        `eval runs need macOS's ${sandboxExec} to sandbox the checks: an attempt's checks run an agent's code`,
      );
  }
  const dir = await ensureEvalsDir(settings.evals.dir);
  const cases = selectCases(loadCases(dir), opts.selection, opts.tuning);
  if (cases.length === 0) throw new Error(`no eval case to run (${selectionLabel(opts.selection)})`);
  const k = settings.evals.k;
  const startedAt = now().toISOString();
  let runtime: { runtime: string; model: string } | null = null;
  const results: CaseResult[] = [];
  for (const c of cases) {
    const attempts: AttemptResult[] = [];
    for (let attempt = 1; attempt <= k; attempt++) {
      deps.log?.(`${c.id}: attempt ${attempt} of ${k}`);
      const r = await runAttempt(deps, c, attempt);
      runtime ??= r.runtime;
      attempts.push(r.result);
    }
    results.push({ id: c.id, ...caseScores(attempts), attempts });
  }
  const suite: SuiteResult = {
    runId: randomUUID(),
    selection: selectionLabel(opts.selection),
    tuning: opts.tuning,
    brainVersion: deps.instructions.version(),
    runtime: runtime?.runtime ?? "unknown",
    model: runtime?.model ?? "unknown",
    k,
    passAt1: mean(results.map((r) => r.passAt1)),
    passHatK: mean(results.map((r) => r.passHatK)),
    cases: results,
    startedAt,
    endedAt: now().toISOString(),
  };
  deps.store.save(suite);
  return suite;
}

export function selectionLabel(s: EvalSelection): string {
  return s.kind === "case" ? `case ${s.id}` : s.kind;
}

/**
 * The case's repository frozen at its base: a bare copy holding only the base and its history (the real merge is in
 * the source's history and must not be readable), with a detached worktree at the base.
 */
async function freeze(c: EvalCase, root: string): Promise<{ mirror: string; worktree: string }> {
  const mirror = join(root, "repo.git");
  const worktree = join(root, "work");
  mkdirSync(mirror);
  const git = new Git(mirror);
  await git.run("init", "-q", "--bare");
  await git.run("fetch", "-q", "--no-tags", expandHome(c.repo), c.base);
  await git.run("worktree", "add", "-q", "--detach", worktree, c.base);
  return { mirror, worktree };
}

/** Write a file inside the worktree, never through a link the fang may have planted. */
export function writeInside(root: string, rel: string, content: string): void {
  const realRoot = realpathSync(root);
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..") || isAbsolute(rel))
    throw new Error(`hidden test ${rel} is not a path inside the worktree`);
  // Every folder on the way must be a real folder (never a link) before anything is created under it.
  let dir = realRoot;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) mkdirSync(dir);
    else if (!stat.isDirectory())
      throw new Error(`hidden test ${rel} would be written outside the worktree (${part} is not a folder)`);
  }
  const inside = relative(realRoot, realpathSync(dir));
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error(`hidden test ${rel} would be written outside the worktree`);
  const target = join(dir, parts[parts.length - 1] ?? "");
  if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(target);
  writeFileSync(target, content);
}

/** The case's source repository, as configured and resolved, and its git folder: they hold the real merge. */
async function sourceDirs(c: EvalCase): Promise<string[]> {
  const repo = expandHome(c.repo);
  const common = await new Git(repo).run("rev-parse", "--path-format=absolute", "--git-common-dir");
  const dirs = [repo, common].flatMap((d) => [d, realpathSync(d)]);
  return [...new Set(dirs)];
}

async function runAttempt(
  deps: EvalDeps,
  c: EvalCase,
  attempt: number,
): Promise<{ result: AttemptResult; runtime: { runtime: string; model: string } | null }> {
  const settings = deps.settings.get();
  const checks = deps.checks ?? sandboxedChecks(deps.sandboxExec);
  const command = c.checks ?? settings.evals.checks;
  const root = mkdtempSync(join(deps.workRoot ?? tmpdir(), `boros-eval-${c.id}-`));
  const tempDir = join(root, "tmp");
  mkdirSync(tempDir);
  const result: AttemptResult = {
    attempt,
    passed: false,
    checksPassed: false,
    hiddenPassed: false,
    changedFiles: [],
    unexpectedFiles: [],
    reportStatus: null,
    tokens: 0,
    costUsd: 0,
    durationMs: 0,
    error: null,
  };
  let runtime: { runtime: string; model: string } | null = null;
  let sessionId: string | null = null;
  let mirror: string | null = null;
  try {
    const frozen = await freeze(c, root);
    mirror = frozen.mirror;
    const worktree = frozen.worktree;
    const hiddenDirs = [...(await sourceDirs(c)), ...(deps.hiddenDirs ?? [])];
    const started = Date.now();
    const info = deps.sessions.start({
      project: c.project,
      kind: "fang",
      role: "fang",
      risk: c.risk,
      title: `eval ${c.id} #${attempt}: ${c.title}`,
      cardId: null,
      cwd: worktree,
      level: "executor",
      instructions: deps.instructions.fang(evalBrief(c)),
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
      hiddenDirs,
    });
    sessionId = info.id;
    runtime = { runtime: info.runtime, model: settings.runtimes[info.runtime].tiers[info.tier] };
    const turn = await deps.sessions.send(info.id, FIRST_MESSAGE, "heart");
    deps.sessions.end(info.id);
    sessionId = null;
    result.durationMs = Date.now() - started;
    result.tokens = turn.tokens;
    result.costUsd = turn.costUsd;
    result.reportStatus = parseFangReport(turn.text)?.status ?? null;

    // Grading by outcome only: what changed, the project's checks, then the hidden tests.
    const wt = new Git(worktree);
    await wt.run("add", "-A");
    const diff = await wt.run("diff", "--cached", "--name-only", c.base);
    result.changedFiles = diff ? diff.split("\n") : [];
    const expected = picomatch(c.expectedFiles, { dot: true });
    result.unexpectedFiles = result.changedFiles.filter((f) => !expected(f));
    // The checks get the fang's own sandbox, resolved for Seatbelt: the code they run is the fang's.
    mkdirSync(deps.storesDir, { recursive: true });
    const policy = buildPolicy({
      settings,
      runtime: info.runtime,
      level: "executor",
      project: c.project,
      storesDir: realpathSync(deps.storesDir),
      workDir: realpathSync(worktree),
      readDirs: [],
      hiddenDirs,
      allowWebSearch: false,
      tempDir,
    });
    const passes = async (): Promise<boolean> => {
      const r = await checks({ cwd: worktree, command, policy });
      if (r.timedOut) throw new Error(`the checks timed out: ${command}`);
      return r.ok;
    };
    result.checksPassed = await passes();
    if (result.checksPassed) {
      for (const t of c.hiddenTests) writeInside(worktree, t.path, t.content);
      result.hiddenPassed = await passes();
    }
    result.passed = result.checksPassed && result.hiddenPassed && result.unexpectedFiles.length === 0;
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
    deps.log?.(`${c.id}: attempt ${attempt} failed: ${result.error}`);
  } finally {
    if (sessionId) deps.sessions.end(sessionId);
    if (mirror) await new Git(mirror).tryRun("worktree", "remove", "--force", join(root, "work"));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  return { result, runtime };
}
