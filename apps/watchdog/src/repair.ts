import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { LOG_TAIL_LINES, maskSecrets, repairBrief, tailOf } from "./brief";
import type { CommandOutcome } from "./launchctl";
import { appendToIncident } from "./restore";
import {
  type AgentEnd,
  type AgentLaunch,
  type AgentRunner,
  agentEnv,
  killGroup,
  repairProfile,
} from "./sandbox";
import type { RepairSeen, WatchdogStatus } from "./status";

/** How long after the ladder's last step (it gave up) a still unhealthy heart gets a repair agent. */
export const REPAIR_AFTER_MS = 15 * 60_000;
/** How long the repair agent may run before it is stopped. */
export const REPAIR_TIMEOUT_MS = 60 * 60_000;
/** The folder in the watchdog's folder holding each repair's working copy and temporary folder. */
export const REPAIR_DIR = "repair";
/** The default agent: Claude Code, headless, reading its brief from standard input. */
export const DEFAULT_REPAIR_COMMAND = ["claude", "-p", "--permission-mode", "bypassPermissions"];
/** The file in the watchdog's folder that may hold the agent's model credentials (KEY=value lines). */
export const AGENT_ENV_FILE = "repair-agent.env";
/** The report kept in the incident, at most. */
const REPORT_KEPT = 20_000;
/** The patch kept in the incident when the branch could not be pushed, at most. */
const PATCH_KEPT = 200_000;

/** The watchdog's operations the agent may call. */
export type AgentOp =
  | { op: "status" }
  | { op: "restart" }
  | { op: "rollback" }
  | { op: "restore"; name: string }
  | { op: "cleanup" };

/** Runs a program outside the sandbox (git, gh); never rejects. */
export type Exec = (file: string, args: string[], cwd: string) => Promise<CommandOutcome>;

export const exec: Exec = (file, args, cwd) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error)
          resolve({ ok: false, detail: `${String(stderr)}${String(stdout)}`.trim() || error.message });
        else resolve({ ok: true, detail: String(stdout).trim() });
      },
    );
  });

export interface RepairDeps {
  now: () => Date;
  log: (line: string) => void;
  /** Tells the user; never throws. */
  tell: (title: string, body: string) => Promise<void>;
  /** The watchdog's folder (repairs, incidents, the agent's env file). */
  stateDir: string;
  /** The boros checkout the working copy is cloned from (its `origin` is where the fix branch goes). */
  repoDir: string;
  /** The agent's command; the brief comes on its standard input and in `$BOROS_REPAIR_BRIEF`. */
  command: string[];
  runner: AgentRunner;
  exec: Exec;
  /** The Seatbelt launcher (sandbox-exec). */
  sandboxExec: string;
  /** Logs whose tails go into the brief. */
  logFiles: () => string[];
  /** Secret values the watchdog knows (CLI token, VAPID private key), masked wherever they appear. */
  secrets: () => string[];
  /** Paths the agent may never read (credentials, the CLI token, the VAPID keys). */
  deniedReads: string[];
  /** The watchdog's environment, which the agent's is picked from. */
  env: NodeJS.ProcessEnv;
  /** The release history for the brief. */
  versions: () => string;
  /** Runs one of the watchdog's operations for the agent; the text it answers. */
  operation: (op: AgentOp) => Promise<string>;
  status: WatchdogStatus;
  save: () => void;
}

/** What `start` did: the agent runs, or why it could not start. */
export type RepairStart = { ok: true; branch: string } | { ok: false; why: string };

interface Run {
  seen: RepairSeen;
  ended: AgentEnd | null;
  done: Promise<AgentEnd>;
}

/**
 * The last rung of the ladder (ADR 0041): one headless repair agent at a time, in a Seatbelt sandbox that writes only
 * to its own working copy of the boros repository (on a fresh fix branch) and its temporary folder, without GitHub
 * credentials. It acts on the heart only through the watchdog's operations. When it ends, the watchdog pushes its
 * commits and opens a pull request (never merges it), appends its report to the incident, notifies and removes both
 * folders.
 */
export class RepairAgent {
  private run: Run | null = null;

  constructor(private readonly d: RepairDeps) {}

  running(): boolean {
    return this.run !== null;
  }

  /** Resolves once the running agent's process ended (tests); its results are handled by the next `poll`. */
  async settled(): Promise<void> {
    await this.run?.done;
  }

  /**
   * Starts the agent for the incident recorded in `incidentFile`. Refused while another one runs. Prepares the
   * working copy on a fresh branch from `main`, writes the brief and launches the agent without waiting for it.
   */
  async start(incidentFile: string): Promise<RepairStart> {
    if (this.run) return { ok: false, why: "a repair agent is already running" };
    const now = this.d.now();
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const dir = join(this.d.stateDir, REPAIR_DIR, stamp);
    const worktree = join(dir, "worktree");
    const tmp = join(dir, "tmp");
    const branch = `fix/watchdog-repair-${stamp.slice(0, 19)}`;
    try {
      mkdirSync(tmp, { recursive: true });
      const base = await this.workingCopy(worktree, branch);
      const ops = join(tmp, "ops");
      const opsCommand = join(tmp, "bin", "boros-watchdog");
      writeOpsScript(opsCommand, ops);
      const reportFile = join(tmp, "report.md");
      const briefFile = join(tmp, "brief.md");
      const secrets = this.d.secrets();
      const brief = repairBrief({
        status: this.d.status,
        incident: readJson(incidentFile),
        versions: maskSecrets(this.d.versions(), secrets),
        logs: this.d
          .logFiles()
          .map((file) => ({ file, tail: maskSecrets(tailOf(file, LOG_TAIL_LINES), secrets) })),
        branch,
        opsCommand,
        reportFile,
        minutes: Math.round(REPAIR_TIMEOUT_MS / 60_000),
      });
      writeFileSync(briefFile, brief);
      const launch: AgentLaunch = {
        file: this.d.sandboxExec,
        args: ["-p", repairProfile({ worktree, tmp, deniedReads: this.d.deniedReads }), ...this.d.command],
        cwd: worktree,
        env: agentEnv(
          { ...this.agentSecrets(), ...this.d.env },
          {
            TMPDIR: tmp,
            CLAUDE_CONFIG_DIR: join(tmp, "claude"),
            BOROS_WATCHDOG: opsCommand,
            BOROS_REPAIR_BRIEF: briefFile,
            BOROS_REPAIR_REPORT: reportFile,
          },
        ),
        stdin: brief,
        timeoutMs: REPAIR_TIMEOUT_MS,
      };
      const seen: RepairSeen = {
        incidentFile,
        startedAt: now.toISOString(),
        dir,
        branch,
        base,
        pid: null,
      };
      this.d.status.repair = seen;
      this.d.save();
      const run: Run = {
        seen,
        ended: null,
        done: this.d.runner(launch, (pid) => {
          seen.pid = pid;
          this.d.save();
        }),
      };
      void run.done.then((end) => {
        run.ended = end;
      });
      this.run = run;
      this.d.log(`repair agent started on ${branch} in ${worktree}`);
      return { ok: true, branch };
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      return { ok: false, why: errorText(e) };
    }
  }

  /** Answers the agent's operation requests, and finishes the run once the agent ended. */
  async poll(): Promise<void> {
    const run = this.run;
    if (!run) return;
    await this.answerOps(join(run.seen.dir, "tmp", "ops"));
    if (run.ended) await this.finish(run.seen, run.ended);
  }

  /**
   * After a watchdog restart, a repair the previous process left running: stops what is left of its agent and
   * finishes it (its commits pushed, its report appended), as an agent that was cut short.
   */
  async recover(): Promise<void> {
    const seen = this.d.status.repair;
    if (!seen || this.run) return;
    if (seen.pid !== null) killGroup(seen.pid);
    await this.finish(seen, {
      exitCode: null,
      timedOut: false,
      output: "the watchdog restarted while the repair agent ran: the agent was stopped",
    });
  }

  /** A clone sharing the repository's objects, its origin pointed at GitHub, on `branch` from main. Its base commit. */
  private async workingCopy(worktree: string, branch: string): Promise<string> {
    const { repoDir } = this.d;
    const must = async (args: string[], cwd: string, what: string) => {
      const out = await this.d.exec("git", args, cwd);
      if (!out.ok) throw new Error(`${what}: ${out.detail}`);
      return out.detail;
    };
    const url = await must(["remote", "get-url", "origin"], repoDir, `${repoDir} has no origin`);
    // A clone, not a linked worktree: a linked one writes its commits into the source repository's own .git.
    await must(["clone", "--quiet", "--shared", "--no-checkout", repoDir, worktree], repoDir, "cannot clone");
    await must(["remote", "set-url", "origin", url], worktree, "cannot set the origin");
    const fetched = await this.d.exec("git", ["fetch", "--quiet", "origin", "main"], worktree);
    const base = fetched.ok
      ? await must(["rev-parse", "FETCH_HEAD^{commit}"], worktree, "cannot read main")
      : await must(
          ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"],
          repoDir,
          `cannot fetch main (${fetched.detail}) nor read it in ${repoDir}`,
        );
    await must(["checkout", "--quiet", "-b", branch, base], worktree, "cannot create the fix branch");
    return base;
  }

  /** The model credentials from AGENT_ENV_FILE (only ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN are taken). */
  private agentSecrets(): Record<string, string> {
    const out: Record<string, string> = {};
    let text: string;
    try {
      text = readFileSync(join(this.d.stateDir, AGENT_ENV_FILE), "utf8");
    } catch {
      return out;
    }
    for (const line of text.split("\n")) {
      const m = /^\s*(ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)\s*=\s*(.+?)\s*$/.exec(line);
      if (m?.[1] && m[2]) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    return out;
  }

  private async answerOps(ops: string): Promise<void> {
    const requests = join(ops, "requests");
    let names: string[];
    try {
      names = readdirSync(requests).filter((n) => n.endsWith(".req"));
    } catch {
      return;
    }
    for (const name of names) {
      const id = name.slice(0, -".req".length);
      const file = join(requests, name);
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } finally {
        rmSync(file, { force: true });
      }
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
      const op = parseOp(text);
      let answer: string;
      if (!op)
        answer = `refused: not one of the watchdog's operations (${JSON.stringify(text.trim().slice(0, 80))})`;
      else {
        this.d.log(`the repair agent asked: ${op.op}${op.op === "restore" ? ` ${op.name}` : ""}`);
        try {
          answer = await this.d.operation(op);
        } catch (e) {
          answer = `failed: ${errorText(e)}`;
        }
      }
      const out = join(ops, "answers", `${id}.txt`);
      mkdirSync(join(ops, "answers"), { recursive: true });
      writeFileSync(`${out}.tmp`, `${answer}\n`);
      renameSync(`${out}.tmp`, out);
    }
  }

  /** Pushes the agent's commits and opens a pull request, appends the report to the incident, notifies, cleans up. */
  private async finish(seen: RepairSeen, end: AgentEnd): Promise<void> {
    const worktree = join(seen.dir, "worktree");
    const tmp = join(seen.dir, "tmp");
    const secrets = this.d.secrets();
    const reportFile = join(tmp, "report.md");
    const written = existsSync(reportFile) ? readFileSync(reportFile, "utf8") : "";
    const report = maskSecrets(
      written.trim() || end.output.trim() || "(the agent wrote no report)",
      secrets,
    ).slice(-REPORT_KEPT);
    const ending = end.timedOut
      ? `stopped after ${Math.round(REPAIR_TIMEOUT_MS / 60_000)} minutes`
      : end.exitCode === null
        ? "stopped"
        : `exited with code ${end.exitCode}`;
    const range = `${seen.base}..refs/heads/${seen.branch}`;
    const count = await this.d.exec("git", ["rev-list", "--count", range], worktree);
    const commits = count.ok ? Number(count.detail) || 0 : 0;
    let pullRequest: string | null = null;
    let problem: string | null = null;
    let patch: string | null = null;
    if (commits > 0) {
      const pushed = await this.d.exec(
        "git",
        ["push", "--quiet", "origin", `refs/heads/${seen.branch}:refs/heads/${seen.branch}`],
        worktree,
      );
      if (!pushed.ok) {
        problem = `pushing ${seen.branch} failed: ${pushed.detail}`;
        const diff = await this.d.exec("git", ["format-patch", "--stdout", range], worktree);
        patch = diff.ok ? maskSecrets(diff.detail, secrets).slice(0, PATCH_KEPT) : null;
      } else {
        const subject = await this.d.exec("git", ["log", "--reverse", "--format=%s", range], worktree);
        const title =
          (subject.ok ? subject.detail.split("\n")[0] : "") || `fix: watchdog repair ${seen.branch}`;
        const bodyFile = join(tmp, "pull-request.md");
        writeFileSync(
          bodyFile,
          `A fix by the boros watchdog's repair agent (ADR 0041), made while the heart was unhealthy. The watchdog never merges it: boros reviews and merges it through its normal gate once the heart is healthy.\n\n## The agent's report\n\n${report}\n`,
        );
        const opened = await this.d.exec(
          "gh",
          [
            "pr",
            "create",
            "--head",
            seen.branch,
            "--base",
            "main",
            "--title",
            title,
            "--body-file",
            bodyFile,
          ],
          worktree,
        );
        if (opened.ok) pullRequest = opened.detail.split("\n").filter(Boolean).at(-1) ?? opened.detail;
        else problem = `${seen.branch} was pushed, but opening its pull request failed: ${opened.detail}`;
      }
    }
    const outcome =
      commits === 0
        ? "no commits: nothing was pushed"
        : pullRequest
          ? `${commits} commit${commits === 1 ? "" : "s"} on ${seen.branch}, pull request ${pullRequest}`
          : (problem ?? "");
    try {
      appendToIncident(seen.incidentFile, {
        startedAt: seen.startedAt,
        endedAt: this.d.now().toISOString(),
        ending,
        branch: seen.branch,
        commits,
        pullRequest,
        problem,
        report,
        ...(patch ? { patch } : {}),
      });
    } catch (e) {
      this.d.log(`cannot append the repair report to ${seen.incidentFile}: ${errorText(e)}`);
    }
    this.d.log(`repair agent ${ending}: ${outcome}`);
    await this.d.tell(
      "boros watchdog: the repair agent finished",
      `The repair agent ${ending}: ${outcome}. ${firstLine(report)}`.slice(0, 300),
    );
    rmSync(seen.dir, { recursive: true, force: true });
    this.run = null;
    this.d.status.repair = null;
    this.d.save();
  }
}

/** The agent's request (`<op>\n<arg>\n`), or null when it is not one of the operations. */
export function parseOp(text: string): AgentOp | null {
  const [op = "", arg = ""] = text.split("\n").map((l) => l.trim());
  switch (op) {
    case "status":
    case "restart":
    case "rollback":
    case "cleanup":
      return { op };
    case "restore":
      return arg ? { op, name: arg } : null;
    default:
      return null;
  }
}

/**
 * The command the agent calls the watchdog with: it leaves a request in `ops/requests` (the only place it can write
 * besides its working copy) and prints the watchdog's answer.
 */
export function opsScript(ops: string): string {
  const quoted = `'${ops.replace(/'/g, "'\\''")}'`;
  return `#!/bin/sh
# Calls one of the boros watchdog's operations: status, restart, rollback, restore <backup>, cleanup.
ops=${quoted}
case "$1" in
  status|restart|rollback|cleanup) arg="" ;;
  restore) [ -n "$2" ] || { echo "usage: $0 restore <backup>" >&2; exit 2; }; arg="$2" ;;
  *) echo "usage: $0 status|restart|rollback|restore <backup>|cleanup" >&2; exit 2 ;;
esac
id="$$-$(date +%s)"
mkdir -p "$ops/requests" "$ops/answers"
printf '%s\\n%s\\n' "$1" "$arg" > "$ops/requests/$id.part" && mv "$ops/requests/$id.part" "$ops/requests/$id.req"
i=0
while [ ! -f "$ops/answers/$id.txt" ]; do
  i=$((i + 1))
  [ "$i" -gt 600 ] && { echo "the watchdog did not answer within 10 minutes" >&2; exit 1; }
  sleep 1
done
cat "$ops/answers/$id.txt"
rm -f "$ops/answers/$id.txt"
`;
}

function writeOpsScript(file: string, ops: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, opsScript(ops));
  chmodSync(file, 0o755);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { unreadable: file, error: errorText(e) };
  }
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((l) => l.trim())
      ?.trim() ?? ""
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
