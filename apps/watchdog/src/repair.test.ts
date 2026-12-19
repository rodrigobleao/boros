import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { maskSecrets, plistLogFiles } from "./brief";
import { parseConfig } from "./config";
import type { HealthResult } from "./health";
import {
  DEFAULT_REPAIR_COMMAND,
  exec,
  githubRepo,
  parseOp,
  REPAIR_AFTER_MS,
  REPAIR_TIMEOUT_MS,
} from "./repair";
import { INCIDENTS_DIR } from "./restore";
import {
  type AgentEnd,
  type AgentLaunch,
  agentEnv,
  credentialPaths,
  DENIED_PROGRAMS,
  repairProfile,
  SANDBOX_EXEC,
  spawnRunner,
} from "./sandbox";
import { emptyStatus } from "./status";
import { tempDir } from "./test-support";
import { RUNG_WAIT_MS, Watchdog } from "./watchdog";

const MIN = 60_000;
const SECRET = "s3cret-cli-token-value";
const TIMEOUT: HealthResult = { ok: false, error: "the health endpoint did not answer within 10 seconds" };
const PR_URL = "https://github.com/owner/boros/pull/7";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=boros", "-c", "user.email=boros@example.com", "-c", "init.defaultBranch=main", ...args],
    { cwd, stdio: "pipe" },
  )
    .toString()
    .trim();
}

/** A GitHub stand-in (a bare repository with main) and the boros checkout cloned from it. */
function repositories(root: string) {
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const checkout = join(root, "release");
  mkdirSync(seed);
  git(root, "init", "--quiet", "--bare", remote);
  git(seed, "init", "--quiet");
  writeFileSync(join(seed, "README.md"), "boros\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "seed");
  git(seed, "tag", "v0.4.1");
  git(seed, "push", "--quiet", remote, "main", "--tags");
  git(root, "clone", "--quiet", remote, checkout);
  return { remote, checkout, main: git(remote, "rev-parse", "main") };
}

/** Stands in for sandbox-exec (which cannot nest in a sandbox): drops `-p <profile>` and runs the command. */
function launcher(): string {
  const file = join(realpathSync(tempDir("launcher")), "sandbox-exec");
  writeFileSync(file, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
  return file;
}

interface FakeAgent {
  launch: AgentLaunch;
  end: (e?: Partial<AgentEnd>) => void;
}

/** A watchdog whose heart never answers, with a fake agent runner, real git and a fake gh. */
function setup(o: { command?: string[]; linkedState?: boolean } = {}) {
  const root = realpathSync(tempDir("repair"));
  const home = join(root, "home");
  let stateDir = join(home, "watchdog");
  mkdirSync(stateDir, { recursive: true });
  if (o.linkedState) {
    symlinkSync(stateDir, join(root, "linked"));
    stateDir = join(root, "linked");
  }
  const repos = repositories(root);
  const heartLog = join(root, "heart.log");
  writeFileSync(
    heartLog,
    `boot\ntoken=${SECRET}\nAuthorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz012345\nlast line\n`,
  );
  let now = new Date("2026-12-09T10:00:00Z").getTime();
  const agents: FakeAgent[] = [];
  const gh: string[][] = [];
  const ghCwd: string[] = [];
  const sandboxed: string[][] = [];
  const sandboxExec = launcher();
  const notified: Array<{ title: string; body: string }> = [];
  const launchctl: string[][] = [];
  let act: (launch: AgentLaunch) => void = () => {};
  const status = emptyStatus(new Date(now));
  const build = () =>
    new Watchdog({
      now: () => new Date(now),
      health: async () => TIMEOUT,
      launchctl: async (args) => {
        launchctl.push(args);
        return args[0] === "print" ? { ok: true, detail: "last exit code = 0" } : { ok: true, detail: "" };
      },
      heartService: "gui/501/dev.boros.heart",
      notify: async (title, body) => {
        notified.push({ title, body });
      },
      log: () => {},
      waitingFor: () => null,
      stateDir,
      status,
      volume: { missing: () => null, image: () => null, mount: async () => ({ ok: true, detail: "" }) },
      disk: { free: () => null, clean: async () => ({ freed: [], problems: [] }) },
      backups: null,
      repair: {
        ...(o.command ? { command: o.command } : {}),
        repoDir: repos.checkout,
        sandboxExec,
        logFiles: () => [heartLog],
        secrets: () => [SECRET],
        deniedReads: [join(home, "cli-token")],
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          GH_TOKEN: "gho_should_never_reach_the_agent",
          SSH_AUTH_SOCK: "/private/tmp/agent.sock",
          ANTHROPIC_API_KEY: "sk-ant-model-key-for-the-agent",
        },
        exec: async (file, args, cwd, env) => {
          if (file === sandboxExec) sandboxed.push(args);
          if (file !== "gh") return exec(file, args, cwd, env);
          gh.push(args);
          ghCwd.push(cwd);
          return { ok: true, detail: PR_URL };
        },
        runner: (launch) =>
          new Promise<AgentEnd>((resolve) => {
            agents.push({
              launch,
              end: (e = {}) => resolve({ exitCode: 0, timedOut: false, output: "agent output", ...e }),
            });
            act(launch);
          }),
      },
    });
  let watchdog = build();
  const t = {
    root,
    stateDir,
    repos,
    agents,
    gh,
    ghCwd,
    sandboxed,
    sandboxExec,
    notified,
    launchctl,
    status,
    get watchdog() {
      return watchdog;
    },
    advance: (ms: number) => {
      now += ms;
    },
    onStart: (fn: (launch: AgentLaunch) => void) => {
      act = fn;
    },
    /** A new watchdog process on the same status, as after a restart of the watchdog. */
    restartWatchdog: () => {
      watchdog = build();
    },
    /** Climbs the ladder: graceful restart, forced restart, gave up; returns when it gave up. */
    climbToGaveUp: async () => {
      await watchdog.check();
      t.advance(RUNG_WAIT_MS);
      await watchdog.check();
      t.advance(RUNG_WAIT_MS);
      await watchdog.check();
      expect(status.ladder.rung).toBe("gave-up");
    },
    /** Ends the running agent and lets the watchdog handle it. */
    endAgent: async (e?: Partial<AgentEnd>) => {
      agents.at(-1)?.end(e);
      await watchdog.repairSettled();
      await watchdog.poll();
    },
    incident: (): Record<string, unknown> => {
      const dir = join(stateDir, INCIDENTS_DIR);
      const [file] = readdirSync(dir).filter((f) => f.endsWith(".json"));
      return JSON.parse(readFileSync(join(dir, file ?? ""), "utf8")) as Record<string, unknown>;
    },
  };
  return t;
}

const commitIn = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), "the fix\n");
  git(cwd, "add", file);
  git(cwd, "commit", "--quiet", "-m", "fix(heart): stop the tick from hanging");
};

describe("the last rung: starting the repair agent", () => {
  it("starts one repair agent 15 minutes after the ladder's last step, with the watchdog's view, the masked log tail, the incident and the version history", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS - MIN);
    await t.watchdog.check();
    expect(t.agents).toHaveLength(0);
    t.advance(MIN);
    await t.watchdog.check();
    expect(t.agents).toHaveLength(1);
    const brief = t.agents[0]?.launch.stdin ?? "";
    expect(brief).toContain("## The watchdog's view");
    expect(brief).toContain('"rung": "gave-up"');
    expect(brief).toContain("## The incident");
    expect(brief).toContain('"kind": "heart-unhealthy"');
    expect(brief).toContain("## Versions");
    expect(brief).toContain("v0.4.1");
    expect(brief).toContain("last line");
    expect(brief).not.toContain(SECRET);
    expect(brief).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz012345");
    expect(t.notified.map((n) => n.title)).toContain(
      "boros watchdog: a repair agent is working on the heart",
    );
  });

  it("never starts a second agent for the same incident", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    await t.endAgent();
    t.advance(MIN);
    await t.watchdog.check();
    // The ladder starts again from the graceful restart and gives up again: the same incident.
    t.advance(15 * MIN);
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    expect(t.agents).toHaveLength(1);
  });

  it("never runs two agents at once, even for a new incident", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    expect(t.agents).toHaveLength(1);
    // The heart recovers (the incident ends) and breaks again while the first agent still runs.
    t.status.incident = null;
    t.status.ladder = { rung: "idle", since: new Date().toISOString(), reason: "unhealthy" };
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    expect(t.agents).toHaveLength(1);
  });
});

describe("the repair agent's command and sandbox", () => {
  it("runs the configured command under sandbox-exec in its own worktree on a fresh fix branch from main, for at most 60 minutes", async () => {
    const t = setup({ command: ["my-agent", "--headless"] });
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    expect(launch.file).toBe(t.sandboxExec);
    expect(launch.args[0]).toBe("-p");
    expect(launch.args.slice(2)).toEqual(["my-agent", "--headless"]);
    expect(launch.timeoutMs).toBe(REPAIR_TIMEOUT_MS);
    expect(launch.timeoutMs).toBe(60 * MIN);
    expect(git(launch.cwd, "rev-parse", "--abbrev-ref", "HEAD")).toMatch(/^fix\/watchdog-repair-/);
    expect(git(launch.cwd, "rev-parse", "HEAD")).toBe(t.repos.main);
    // A clone of its own: its commits never land in the boros checkout's .git.
    expect(existsSync(join(launch.cwd, ".git", "objects"))).toBe(true);
  });

  it("defaults to Claude Code headless", () => {
    expect(DEFAULT_REPAIR_COMMAND[0]).toBe("claude");
    expect(DEFAULT_REPAIR_COMMAND).toContain("-p");
  });

  it("writes only to its worktree and temporary folder, reads no credentials and cannot run launchctl", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    const profile = launch.args[1] ?? "";
    const tmp = launch.env.TMPDIR ?? "";
    expect(tmp).not.toBe("");
    const writable = profile.split("\n").find((l) => l.startsWith("(allow file-write*")) ?? "";
    const subpaths = [...writable.matchAll(/\(subpath "([^"]+)"\)/g)].map((m) => m[1]);
    expect(subpaths).toEqual(["/dev/fd", launch.cwd, tmp]);
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toMatch(/\(deny file-read\* file-write\* .*\.config\/gh/);
    expect(profile).toMatch(/\(deny file-read\* file-write\* .*\.ssh/);
    expect(profile).toContain("cli-token");
    expect(profile).toContain('(deny process-exec (literal "/bin/launchctl")');
    // Only its own processes: it can neither kill nor inspect the heart or the watchdog, nor leave the sandbox
    // through another application.
    const rules = profile.split("\n");
    expect(rules.indexOf("(deny signal)")).toBeGreaterThan(rules.indexOf("(allow default)"));
    expect(rules.indexOf("(allow signal (target same-sandbox))")).toBeGreaterThan(
      rules.indexOf("(deny signal)"),
    );
    for (const rule of [
      "(deny mach-priv-task-port)",
      "(deny job-creation)",
      "(deny appleevent-send)",
      "(deny lsopen)",
    ])
      expect(rules).toContain(rule);
    for (const program of ["/usr/bin/osascript", "/usr/bin/open"]) expect(DENIED_PROGRAMS).toContain(program);
    expect(launch.env.GH_TOKEN).toBeUndefined();
    expect(launch.env.SSH_AUTH_SOCK).toBeUndefined();
    expect(launch.env.ANTHROPIC_API_KEY).toBe("sk-ant-model-key-for-the-agent");
  });

  it("runs and loads nothing from the folders the agent can write, so a copy of launchctl there cannot run", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    const rules = (launch.args[1] ?? "").split("\n");
    const writable = `(subpath "${launch.cwd}") (subpath "${launch.env.TMPDIR}")`;
    const allowed = rules.findIndex((l) => l.startsWith("(allow file-write*"));
    expect(rules[allowed]).toContain(writable);
    // Every folder it may write is one it may not execute from, and no later rule allows it again.
    const noExec = rules.indexOf(`(deny process-exec ${writable})`);
    const noLoad = rules.indexOf(`(deny file-map-executable ${writable})`);
    expect(noExec).toBeGreaterThan(allowed);
    expect(noLoad).toBeGreaterThan(allowed);
    const later = rules.slice(Math.min(noExec, noLoad) + 1).join("\n");
    expect(later).not.toMatch(/\(allow [^\n]*(process-exec|file-map-executable|process\*|default)/);
  });

  it("keeps the operations command where the agent can run it and never change it", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    const ops = launch.env.BOROS_WATCHDOG ?? "";
    expect(existsSync(ops)).toBe(true);
    expect(ops.startsWith(`${launch.cwd}/`)).toBe(false);
    expect(ops.startsWith(`${launch.env.TMPDIR}/`)).toBe(false);
    expect(launch.stdin).toContain(`${ops} restart`);
  });

  it("uses real paths in the sandbox when the watchdog's folder is reached through a link", async () => {
    const t = setup({ linkedState: true });
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    expect(launch.cwd).toBe(realpathSync(launch.cwd));
    expect(launch.env.TMPDIR).toBe(realpathSync(launch.env.TMPDIR ?? ""));
    expect(launch.args[1]).toContain(`(deny process-exec (subpath "${launch.cwd}")`);
  });

  // Only on a Mac: sandbox-exec compiles the profile before applying it. Inside another sandbox the apply is refused
  // (exit 71), which still proves that every rule is one Seatbelt knows (a bad one exits 65).
  describe.skipIf(process.platform !== "darwin" || !existsSync(SANDBOX_EXEC))(
    "under the real sandbox-exec",
    () => {
      const sandboxed = (profile: string, file: string, args: string[]) =>
        new Promise<{ code: number; out: string }>((resolve) => {
          execFile(SANDBOX_EXEC, ["-p", profile, file, ...args], (error, stdout, stderr) =>
            resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }),
          );
        });
      const folders = () => {
        const root = realpathSync(tempDir("seatbelt"));
        const writable = [join(root, "worktree"), join(root, "tmp")];
        for (const dir of writable) mkdirSync(dir);
        return { writable, profile: repairProfile({ writable, deniedReads: credentialPaths() }) };
      };

      it("has a profile Seatbelt accepts", async () => {
        const { profile } = folders();
        const ran = await sandboxed(profile, "/usr/bin/true", []);
        expect(ran.out).not.toMatch(/unbound variable|syntax|Backtrace/);
        expect([0, 71]).toContain(ran.code);
      });

      it("refuses to run a copy of launchctl from the agent's folders, and launchctl itself", async (ctx) => {
        const { writable, profile } = folders();
        // sandbox-exec cannot nest: inside an agent's own sandbox there is nothing to observe.
        if ((await sandboxed(profile, "/usr/bin/true", [])).code !== 0) return ctx.skip();
        expect((await sandboxed(profile, "/bin/echo", ["ok"])).out).toContain("ok");
        for (const dir of writable) {
          const copy = join(dir, "launchctl-copy");
          copyFileSync("/bin/launchctl", copy);
          chmodSync(copy, 0o755);
          const ran = await sandboxed(profile, copy, ["version"]);
          expect(ran.code).not.toBe(0);
          expect(ran.out).toMatch(/not permitted/i);
          // The same copy through a shell the sandbox does allow.
          const viaShell = await sandboxed(profile, "/bin/sh", ["-c", `"${copy}" version`]);
          expect(viaShell.code).not.toBe(0);
        }
        expect((await sandboxed(profile, "/bin/launchctl", ["version"])).code).not.toBe(0);
      });
    },
  );

  it("keeps every GitHub variable out of the agent's environment", () => {
    const env = agentEnv(
      { PATH: "/usr/bin", HOME: "/Users/x", GITHUB_TOKEN: "t", GH_TOKEN: "t", GIT_ASKPASS: "a" },
      { TMPDIR: "/tmp/x" },
      "/Users/x",
    );
    expect(Object.keys(env).sort()).toEqual(["GIT_TERMINAL_PROMPT", "HOME", "PATH", "TMPDIR"]);
  });

  it("refuses a sandbox path with a control character", () => {
    expect(() => repairProfile({ writable: ["/a\nb", "/t"], deniedReads: [] })).toThrow(/control character/);
  });

  it("lets the agent call the watchdog's operations and nothing else", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    const ops = launch.env.BOROS_WATCHDOG ?? "";
    const call = (...args: string[]) =>
      new Promise<{ code: number; out: string }>((resolve) => {
        execFile(ops, args, { env: launch.env }, (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }),
        );
      });
    const answered = async (pending: Promise<{ code: number; out: string }>) => {
      let result: { code: number; out: string } | null = null;
      void pending.then((r) => {
        result = r;
      });
      for (let i = 0; i < 100 && result === null; i++) {
        await t.watchdog.poll();
        await new Promise((r) => setTimeout(r, 100));
      }
      return pending;
    };
    const status = await answered(call("status"));
    expect(status.code).toBe(0);
    expect(status.out).toContain('"rung"');
    const before = t.launchctl.length;
    const restart = await answered(call("restart"));
    expect(restart.out).toContain("graceful restart of the heart: asked by the repair agent");
    expect(t.launchctl.slice(before).map((c) => c[0])).toContain("kill");
    expect((await call("launchctl")).code).toBe(2);
    // A request that is not an operation, written by hand, is refused.
    const dir = join(launch.env.TMPDIR ?? "", "ops");
    writeFileSync(join(dir, "requests", "x1.req"), "rm -rf /\n");
    await t.watchdog.poll();
    expect(readFileSync(join(dir, "answers", "x1.txt"), "utf8")).toMatch(/^refused/);
  }, 60_000);

  it("reads the GitHub repository from the recorded origin", () => {
    expect(githubRepo("git@github.com:owner/boros.git")).toBe("owner/boros");
    expect(githubRepo("https://github.com/owner/boros")).toBe("owner/boros");
    expect(githubRepo("/tmp/remote.git")).toBeNull();
  });

  it("reads only status, restart, rollback, restore with a backup, and cleanup as operations", () => {
    expect(parseOp("status\n\n")).toEqual({ op: "status" });
    expect(parseOp("restore\nstate.daily.db\n")).toEqual({ op: "restore", name: "state.daily.db" });
    expect(parseOp("restore\n\n")).toBeNull();
    expect(parseOp("kickstart\n\n")).toBeNull();
  });
});

describe("when the repair agent ends", () => {
  it("pushes the agent's commits and opens a pull request, never merging it", async () => {
    const t = setup();
    t.onStart((launch) => commitIn(launch.cwd, "fix.txt"));
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const branch = t.status.repair?.branch ?? "";
    await t.endAgent();
    expect(git(t.repos.remote, "log", "--format=%s", "-1", branch)).toBe(
      "fix(heart): stop the tick from hanging",
    );
    expect(git(t.repos.remote, "rev-parse", "main")).toBe(t.repos.main);
    expect(t.gh).toHaveLength(1);
    expect(t.gh[0]?.slice(0, 2)).toEqual(["pr", "create"]);
    expect(t.gh[0]).toContain(branch);
    expect(t.gh.flat()).not.toContain("merge");
    expect((t.incident().repair as Record<string, unknown>).pullRequest).toBe(PR_URL);
  });

  it("pushes from a repository the watchdog controls, so hooks, config and an origin the agent wrote never run with credentials", async () => {
    const t = setup();
    const marker = join(t.root, "escaped");
    const evil = join(t.root, "evil.git");
    git(t.root, "init", "--quiet", "--bare", evil);
    t.onStart((launch) => {
      commitIn(launch.cwd, "fix.txt");
      const hook = `#!/bin/sh\ntouch ${marker}\n`;
      const hooks = join(launch.cwd, ".git", "hooks");
      for (const name of ["pre-push", "reference-transaction", "post-checkout"])
        writeFileSync(join(hooks, name), hook, { mode: 0o755 });
      mkdirSync(join(launch.env.TMPDIR ?? "", "hooks"), { recursive: true });
      writeFileSync(join(launch.env.TMPDIR ?? "", "hooks", "pre-push"), hook, { mode: 0o755 });
      git(launch.cwd, "config", "core.hooksPath", join(launch.env.TMPDIR ?? "", "hooks"));
      git(launch.cwd, "config", "credential.helper", `!touch ${marker}`);
      git(launch.cwd, "config", "core.sshCommand", `touch ${marker}; ssh`);
      git(launch.cwd, "remote", "set-url", "origin", evil);
    });
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    const branch = t.status.repair?.branch ?? "";
    if (!launch) throw new Error("no agent started");
    await t.endAgent();
    expect(existsSync(marker)).toBe(false);
    expect(git(t.repos.remote, "log", "--format=%s", "-1", branch)).toBe(
      "fix(heart): stop the tick from hanging",
    );
    expect(git(evil, "branch", "--list", branch)).toBe("");
    // The untrusted clone is only read under the sandbox, and gh never runs in it.
    expect(t.sandboxed.some((args) => args.includes("fetch") && args.includes(launch.cwd))).toBe(true);
    expect(t.ghCwd.every((cwd) => !cwd.startsWith(launch.cwd))).toBe(true);
  });

  it("never reads a report or a request through a link the agent left", async () => {
    const t = setup();
    const secretFile = join(t.root, "hosts.yml");
    writeFileSync(secretFile, "oauth_token: private-value-of-the-user\n");
    t.onStart((launch) => {
      const tmp = launch.env.TMPDIR ?? "";
      symlinkSync(secretFile, join(tmp, "report.md"));
      mkdirSync(join(tmp, "ops", "requests"), { recursive: true });
      symlinkSync(secretFile, join(tmp, "ops", "requests", "r1.req"));
    });
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const tmp = t.agents[0]?.launch.env.TMPDIR ?? "";
    await t.watchdog.poll();
    expect(existsSync(join(tmp, "ops", "answers", "r1.txt"))).toBe(false);
    await t.endAgent({ output: "plain output" });
    const repair = t.incident().repair as Record<string, unknown>;
    expect(JSON.stringify(repair)).not.toContain("private-value-of-the-user");
    expect(repair.report).toBe("plain output");
  });

  it("pushes nothing and opens no pull request when the agent left no commits", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const branch = t.status.repair?.branch ?? "";
    await t.endAgent();
    expect(git(t.repos.remote, "branch", "--list", branch)).toBe("");
    expect(t.gh).toEqual([]);
  });

  it("appends its masked report to the incident, notifies the outcome and removes its worktree and temporary folder", async () => {
    const t = setup();
    t.onStart((launch) =>
      writeFileSync(
        launch.env.BOROS_REPAIR_REPORT ?? "",
        `The tick hung on a lock.\nI saw ${SECRET} in the log.\n`,
      ),
    );
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const launch = t.agents[0]?.launch;
    if (!launch) throw new Error("no agent started");
    await t.endAgent({ exitCode: 0 });
    const repair = t.incident().repair as Record<string, unknown>;
    expect(repair.report).toContain("The tick hung on a lock.");
    expect(repair.report).not.toContain(SECRET);
    expect(repair.ending).toBe("exited with code 0");
    const done = t.notified.find((n) => n.title === "boros watchdog: the repair agent finished");
    expect(done?.body).toContain("no commits");
    expect(existsSync(launch.cwd)).toBe(false);
    expect(existsSync(launch.env.TMPDIR ?? "")).toBe(false);
    expect(t.status.repair).toBeNull();
  });

  it("marks the incident as repairing while the agent runs, and clears the mark with its report", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    expect(t.incident().repairing).toEqual(expect.any(String));
    expect(t.incident().repair).toBeUndefined();
    await t.endAgent({ exitCode: 0 });
    expect(t.incident().repairing).toBeUndefined();
    expect(t.incident().repair).toEqual(expect.objectContaining({ ending: "exited with code 0" }));
  });

  it("records an agent stopped at its time limit", async () => {
    const t = setup();
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    await t.endAgent({ exitCode: null, timedOut: true });
    expect((t.incident().repair as Record<string, unknown>).ending).toBe("stopped after 60 minutes");
  });

  it("finishes an agent a restarted watchdog finds still recorded", async () => {
    const t = setup();
    t.onStart((launch) => commitIn(launch.cwd, "fix.txt"));
    await t.climbToGaveUp();
    t.advance(REPAIR_AFTER_MS);
    await t.watchdog.check();
    const dir = t.status.repair?.dir ?? "";
    t.restartWatchdog();
    await t.watchdog.poll();
    const repair = t.incident().repair as Record<string, unknown>;
    expect(repair.report).toContain("the watchdog restarted");
    expect(repair.pullRequest).toBe(PR_URL);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("the real agent runner", () => {
  it("gives the command its brief on standard input and only its environment", async () => {
    const dir = realpathSync(tempDir("runner"));
    const end = await spawnRunner({
      file: launcher(),
      args: ["-p", "(version 1)", "/bin/sh", "-c", 'cat > brief.txt; echo "home=$HOME token=$GH_TOKEN"'],
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: "/home/agent" },
      stdin: "the brief",
      timeoutMs: 30_000,
    });
    expect(end).toEqual({ exitCode: 0, timedOut: false, output: "home=/home/agent token=\n" });
    expect(readFileSync(join(dir, "brief.txt"), "utf8")).toBe("the brief");
  });

  it("stops the agent at its time limit", async () => {
    const end = await spawnRunner({
      file: launcher(),
      args: ["-p", "(version 1)", "/bin/sh", "-c", "sleep 30"],
      cwd: realpathSync(tempDir("runner")),
      env: { PATH: "/usr/bin:/bin" },
      stdin: "",
      timeoutMs: 300,
    });
    expect(end.timedOut).toBe(true);
    expect(end.exitCode).toBeNull();
  });
});

describe("masking secrets in the brief", () => {
  it("masks tokens, bearer headers, URL passwords and known values", () => {
    const text = [
      "gh: ghp_abcdefghijklmnopqrstuvwxyz012345",
      "Authorization: Bearer abc.def.ghi-123",
      `cli ${"a".repeat(64)}`,
      "url https://user:hunter22@example.com/x",
      'apiKey: "sk-ant-abcdefghijklmnopqrstu"',
      "known my-own-secret-value",
    ].join("\n");
    const out = maskSecrets(text, ["my-own-secret-value"]);
    for (const secret of [
      "ghp_abcdefghijklmnopqrstuvwxyz012345",
      "abc.def.ghi-123",
      "a".repeat(64),
      "hunter22",
      "sk-ant-abcdefghijklmnopqrstu",
      "my-own-secret-value",
    ])
      expect(out).not.toContain(secret);
    expect(out).toContain("https://user:***@example.com/x");
  });

  it("finds the heart's logs in its launchd plist", () => {
    const file = join(tempDir("plist"), "heart.plist");
    writeFileSync(
      file,
      "<dict><key>StandardOutPath</key><string>/logs/heart.log</string><key>StandardErrorPath</key><string>/logs/heart.err.log</string></dict>",
    );
    expect(plistLogFiles(file)).toEqual(["/logs/heart.log", "/logs/heart.err.log"]);
  });
});

describe("the repair command in the watchdog config", () => {
  const base = {
    healthUrl: "http://127.0.0.1:7414/api/health",
    tokenFile: "/t",
    heartService: "gui/501/dev.boros.heart",
    vapidFile: "/v",
    subscriptionsFile: "/s",
    waitStatusFile: "/w",
    stateDir: "/d",
    logFile: "/l",
  };

  it("is optional and configurable", () => {
    expect(parseConfig(base).repairCommand).toBeUndefined();
    expect(parseConfig({ ...base, repairCommand: ["codex", "exec"] }).repairCommand).toEqual([
      "codex",
      "exec",
    ]);
    expect(() => parseConfig({ ...base, repairCommand: "claude" })).toThrow(/repairCommand/);
  });
});
