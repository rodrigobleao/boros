import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

/** macOS's Seatbelt launcher: the repair agent never runs without it. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** What the repair agent is started with: `file` (sandbox-exec) and its arguments, in `cwd`, with only `env`. */
export interface AgentLaunch {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Written to the command's standard input, then closed. */
  stdin: string;
  /** The agent and everything it started are killed after this long. */
  timeoutMs: number;
}

export interface AgentEnd {
  /** The exit code; null when it was killed. */
  exitCode: number | null;
  timedOut: boolean;
  /** The tail of what it printed (stdout and stderr). */
  output: string;
}

/** Starts the agent; `started` gets its process id (to stop it after a watchdog restart). Never rejects. */
export type AgentRunner = (launch: AgentLaunch, started?: (pid: number) => void) => Promise<AgentEnd>;

/** How much of the agent's output is kept. */
const OUTPUT_KEPT = 64 * 1024;

/**
 * The real runner: spawns the launch in its own process group, so a timeout kills the agent with every process it
 * started.
 */
export const spawnRunner: AgentRunner = (launch, started) =>
  new Promise((resolve) => {
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-OUTPUT_KEPT);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(launch.file, launch.args, {
        cwd: launch.cwd,
        env: launch.env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({ exitCode: null, timedOut: false, output: `cannot start the agent: ${errorText(e)}` });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, launch.timeoutMs);
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.stdin?.on("error", () => {
      // The agent may exit without reading its brief: its exit says what happened.
    });
    child.stdin?.end(launch.stdin);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ exitCode: null, timedOut, output: `${output}\ncannot start the agent: ${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // Anything the agent left running in its group goes with it.
      killGroup(child.pid);
      resolve({ exitCode: timedOut ? null : code, timedOut, output });
    });
    if (child.pid !== undefined) started?.(child.pid);
  });

/** Kills a process group; a group already gone is not an error. */
export function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone: nothing left to stop.
  }
}

/** A path as a Seatbelt string literal; a path with a control character is refused rather than escaped. */
export function seatbeltPath(path: string): string {
  if (/\p{Cc}/u.test(path))
    throw new Error(`path with a control character cannot be sandboxed: ${JSON.stringify(path)}`);
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Device files any command writes (its output, /dev/null, terminals). */
const DEVICES = ["/dev/null", "/dev/zero", "/dev/stdout", "/dev/stderr", "/dev/tty", "/dev/dtracehelper"];

/** Credentials no repair agent may read: GitHub and SSH keys, git's stored passwords (ADR 0004). */
export function credentialPaths(userHome: string = homedir()): string[] {
  return [
    join(userHome, ".ssh"),
    join(userHome, ".config", "gh"),
    join(userHome, ".netrc"),
    join(userHome, ".git-credentials"),
    join(userHome, ".config", "git", "credentials"),
    join(userHome, ".gnupg"),
    join(userHome, ".aws"),
  ];
}

/**
 * Programs already on the machine the agent may not run: launchctl (only the watchdog's operations touch the heart),
 * the keychain tool, and the ones that have another program run something outside the sandbox (Apple Events,
 * LaunchServices, Shortcuts, Automator).
 */
export const DENIED_PROGRAMS = [
  "/bin/launchctl",
  "/usr/bin/security",
  "/usr/bin/osascript",
  "/usr/bin/open",
  "/usr/bin/shortcuts",
  "/usr/bin/automator",
];

/** The configured incidents folder's real path (config.ts linkIncidentsFolder); null until the watchdog sets it. */
let incidentsWritable: string | null = null;

/**
 * Lets every repair profile write to the watchdog's incidents folder, and to nothing new besides it (nothing in it may
 * be executed, like the other writable folders). Set once from the config at start (main.ts); repair.ts builds a
 * profile per run, so this is a process-wide setting. Pass the folder's real path: Seatbelt matches real paths.
 */
export function allowIncidentsWrites(realPath: string | null): void {
  if (realPath !== null) seatbeltPath(realPath);
  incidentsWritable = realPath;
}

export interface RepairSandbox {
  /** The only folders it may write: the agent's working copy and temporary folder. */
  writable: string[];
  /** Files and folders it may neither read nor write (credentials, the CLI token, the VAPID keys). */
  deniedReads: string[];
}

/**
 * The repair agent's Seatbelt profile. It writes only to its working copy, its temporary folder and the watchdog's
 * incidents folder (allowIncidentsWrites), and reads no
 * credential. Network stays open (its model's API); without credentials it cannot push to GitHub.
 *
 * It acts on the heart only through the watchdog's operations. Seatbelt cannot filter what a process says to launchd,
 * so the rule is about which code runs: nothing in a folder the agent can write may be executed or loaded as native
 * code (a copy of launchctl, a program it built or downloaded), and launchctl itself may not run. It can signal and
 * inspect only its own processes (never the heart's or the watchdog's), start no launchd job, and reach no program
 * outside the sandbox through Apple Events or LaunchServices, nor the keychain or an SSH agent.
 */
export function repairProfile(s: RepairSandbox): string {
  const list = (paths: string[], kind: "subpath" | "literal") =>
    paths.map((p) => `(${kind} ${seatbeltPath(p)})`).join(" ");
  const writable = list(incidentsWritable ? [...s.writable, incidentsWritable] : s.writable, "subpath");
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${list(DEVICES, "literal")} (subpath "/dev/fd") ${writable})`,
    `(deny file-read* file-write* ${list(s.deniedReads, "subpath")})`,
    `(deny process-exec ${list(DENIED_PROGRAMS, "literal")})`,
    `(deny process-exec ${writable})`,
    `(deny file-map-executable ${writable})`,
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny mach-priv-task-port)",
    "(deny job-creation)",
    "(deny appleevent-send)",
    "(deny lsopen)",
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))',
    '(deny network-outbound (remote unix-socket (path-regex #"^/private/tmp/com\\.apple\\.launchd\\.")))',
  ].join("\n");
}

/** Variables passed on from the watchdog's environment; nothing else is (no GitHub token, no SSH agent). */
const PASSED_ENV = ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "SHELL"];
/** The model's credentials, the only secrets the agent gets. */
export const AGENT_SECRETS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"] as const;
/** Where the tools live on a Mac, as launchd's own PATH holds only the system's. */
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

/** The agent's environment: a short allow-list, its own TMPDIR and PATH, and `extra`. */
export function agentEnv(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string>,
  userHome: string = homedir(),
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...PASSED_ENV, ...AGENT_SECRETS]) {
    const value = base[name];
    if (value) env[name] = value;
  }
  const path = [
    ...(base.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(":"),
    ...EXTRA_PATH,
    join(userHome, ".local", "bin"),
  ];
  env.PATH = [...new Set(path.filter(Boolean))].join(":");
  env.GIT_TERMINAL_PROMPT = "0";
  return { ...env, ...extra };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
