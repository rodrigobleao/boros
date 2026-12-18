import { AsyncLocalStorage } from "node:async_hooks";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { execa, type Result } from "execa";
import { z } from "zod";
import { assertRemoteWrite, remoteRefusal } from "./safety/gate";

/** A line of a conflict marker, as a conflicted file holds them. */
export const CONFLICT_MARKER = /^(<{7}( |$)|={7}$|>{7}( |$))/m;

/** Where the work of a run is kept when it cannot be committed on the card's branch (FIX-137). */
export const keptRef = (branch: string): string => `refs/boros/kept/${branch}`;

type Operation = "rebase" | "merge" | "cherry-pick";

/** The commits an operation combines: what each path was on each of them tells whether a resolution still fits. */
const Sides = z.object({ main: z.string(), card: z.string(), base: z.string() });
export type Sides = z.infer<typeof Sides>;

const SnapshotNote = z.object({
  /** The operation the work was in the middle of; null for plain uncommitted work. */
  op: z.enum(["rebase", "merge", "cherry-pick"]).nullable(),
  sides: Sides,
  /** Conflicted paths nobody had resolved yet: their kept content is never given back. */
  undecided: z.array(z.string()),
  /** Paths still unmerged in the real index before the snapshot staged the worktree's contents. */
  unmerged: z.array(z.string()).optional(),
});
export type KeptWork = z.infer<typeof SnapshotNote> & { ref: string };

/**
 * What following origin's default branch left a checkout at: up to date, with no origin to follow, or left as it was.
 * `behind` counts the commits of `origin/<main>` it lacks, as last fetched.
 */
export type Followed =
  | { kind: "no_origin" }
  | { kind: "current" }
  | { kind: "no_branch"; main: string }
  | {
      kind: "stuck";
      reason: "branch" | "changes" | "diverged" | "refused" | "fetch_failed";
      main: string;
      branch: string | null;
      behind: number;
      /** What git said, for a refused merge or a failed fetch. */
      detail?: string;
      /** The fetch failed, so `behind` may count too few. */
      unfetched?: boolean;
    };

/**
 * Why a git command may not run, or null. A push may only replace the remote's history over the state last fetched
 * (`--force-with-lease`): a plain `--force`, `-f` or a `+refspec` could overwrite an open pull request's branch with
 * work that never saw it.
 */
export function unsafePush(args: readonly string[]): string | null {
  if (args[0] !== "push") return null;
  const bad = args
    .slice(1)
    .find(
      (a) =>
        a === "--force" ||
        a === "--mirror" ||
        a === "--delete" ||
        /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a) ||
        /^\+/.test(a) ||
        /^:/.test(a),
    );
  return bad === undefined ? null : `git push ${bad} is refused: use --force-with-lease`;
}

/**
 * Whether `path` holds a `.git` file pointing to a repository that is not there (FIX-130): git can read nothing of
 * such a worktree, so its work can only be kept as files.
 */
export function brokenWorktree(path: string): boolean {
  const dir = linkedGitDir(path);
  return dir !== null && !existsSync(join(dir, "HEAD"));
}

/** The git folder a linked worktree's `.git` file points to; null when `path` is no linked worktree. */
function linkedGitDir(path: string): string | null {
  const file = join(path, ".git");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(file, "utf8"))?.[1]?.trim();
  return gitdir === undefined ? null : resolve(path, gitdir);
}

/**
 * Whether the checkout at `path` names an `origin`, read from its config file without running git: a caller with
 * nothing to fetch does not have to wait a turn of the event loop to learn it.
 */
export function hasOrigin(path: string): boolean {
  const gitDir = linkedGitDir(path) ?? join(path, ".git");
  // A linked worktree keeps its config in the repository's common folder.
  const common = join(gitDir, "commondir");
  const config = join(
    existsSync(common) ? resolve(gitDir, readFileSync(common, "utf8").trim()) : gitDir,
    "config",
  );
  return existsSync(config) && /^\s*\[remote "origin"\]/m.test(readFileSync(config, "utf8"));
}

/** In a rested worktree's git folder: the commit it was left at, with all its work kept (HEART-111). */
const RESTED = "boros-rested";

/** Whether a run ended and left this worktree for the card's next one (see Git.rest): nothing cut it short. */
export function restedWorktree(path: string): boolean {
  const dir = linkedGitDir(path);
  return dir !== null && existsSync(join(dir, RESTED));
}

/** Beside a worktree being removed: which folder, and which `.git` file, the removal started on (FIX-194). */
const removalRecord = (worktree: string): string => `${resolve(worktree)}.boros-removing`;

/**
 * Which file or folder is at `path`, and when it was last written. The inode alone does not name a file: Linux gives
 * one made again the inode just freed, which its time of writing then tells apart (FIX-200).
 */
function identityOf(path: string): { inode: string; written: string } | null {
  const found = statSync(path, { bigint: true, throwIfNoEntry: false });
  return found ? { inode: String(found.ino), written: String(found.mtimeNs) } : null;
}

/**
 * Whether the folder at `worktree` is what a removal that never finished left of it: files are missing, which are no
 * work of anyone. A worktree added into the same folder since has a `.git` file of its own, so it is not.
 */
function removalCutShort(worktree: string): boolean {
  const record = removalRecord(worktree);
  if (!existsSync(record)) return false;
  // A record an earlier release left has no time of writing.
  const [folder, gitFile, written] = readFileSync(record, "utf8").split(":");
  // The folder's own time changes as the removal empties it, so its inode is all there is to compare.
  if (!folder || identityOf(worktree)?.inode !== folder) return false;
  const now = identityOf(join(worktree, ".git"));
  return now === null || (now.inode === gitFile && (written === undefined || now.written === written));
}

/**
 * Move a worktree git cannot read to `to`, with every file it holds except installed dependencies (`node_modules`),
 * which a package manager brings back and which would fill the disk.
 */
export function setWorktreeAside(path: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  renameSync(path, to);
  removeDependencies(to);
}

function removeDependencies(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // A link is not a directory here: nothing outside the folder is ever followed.
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (entry.name === "node_modules") rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    else removeDependencies(path);
  }
}

/** How long to wait before each retry of a fetch that met a locked ref. */
const LOCKED_REF_RETRY_MS = [100, 500, 2000];
/** A command moving commits to or from a remote that takes this long is hung: it is killed so the ones behind it run. */
const TRANSFER_TIMEOUT_MS = 10 * 60_000;
/** A local command (checkout, worktree, commit and their hooks) running this long is hung and is killed. */
const LOCAL_TIMEOUT_MS = 10 * 60_000;
/** A command that only asks a remote what it holds (`ls-remote`, `remote show`) is hung after this long. */
const QUERY_TIMEOUT_MS = 60_000;

/** Subcommands of `git remote` that talk to the remote; the others (`get-url`, `add`…) only read the config. */
const REMOTE_SUBCOMMANDS = new Set(["update", "prune", "show", "set-head"]);

/**
 * The git command `args` run, past the options before it (`-c key=value`, `-C dir`).
 */
function commandOf(args: readonly string[]): { command: string; rest: readonly string[] } {
  let i = 0;
  while (i < args.length && args[i]?.startsWith("-")) i += args[i] === "-c" || args[i] === "-C" ? 2 : 1;
  return { command: args[i] ?? "", rest: args.slice(i + 1) };
}

/**
 * Whether `args` talk to a remote, and so may hang on the network (FIX-223): every such command runs with a
 * timeout. `set-head` only talks to the remote with `--auto`; `show` not with `-n`.
 */
export function remoteKind(args: readonly string[]): "transfer" | "query" | null {
  const { command, rest } = commandOf(args);
  if (["fetch", "push", "pull", "clone", "fetch-pack", "send-pack"].includes(command)) return "transfer";
  if (command === "ls-remote") return "query";
  if (command === "archive" && rest.some((a) => a.startsWith("--remote"))) return "query";
  if (command === "remote") {
    const sub = rest.find((a) => !a.startsWith("-")) ?? "";
    if (!REMOTE_SUBCOMMANDS.has(sub)) return null;
    if (sub === "set-head" && !rest.some((a) => a === "-a" || a === "--auto")) return null;
    if (sub === "show" && rest.includes("-n")) return null;
    return sub === "show" ? "query" : "transfer";
  }
  if (command === "submodule" && rest.includes("update")) return "transfer";
  return null;
}

/**
 * The process tree of a remote command is killed whole, ssh included: killing git alone leaves its ssh holding the
 * output open, and the command never ends. So it runs in a process group of its own, which a terminal's Ctrl-C would
 * no longer reach: only without a terminal (the heart, a test) is it moved there.
 */
const OWN_GROUP = !process.stdin.isTTY;

/** Kills every process of the group `pid` leads; false when it could not (already gone, or not allowed). */
function killGroup(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, "SIGKILL");
    return true;
  } catch {
    // Called from a timer: a throw here would be uncaught. The caller then kills git itself.
    return false;
  }
}

const gitSignal = new AsyncLocalStorage<AbortSignal>();

/** Scope cancellation to one operation, including Git instances its helpers create and fetches queued behind others. */
export function withGitSignal<T>(signal: AbortSignal, go: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return gitSignal.run(signal, go, signal);
}

/** Run a command with a deadline, killing its process group on timeout or cancellation. */
export async function runBoundedCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    timeout: number | null;
    signal?: AbortSignal;
    git?: boolean;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ r: Result<{ reject: false }>; timedOut: boolean }> {
  const { cwd, timeout, signal, git } = options;
  signal?.throwIfAborted();
  const ownGroup = signal !== undefined || (timeout !== null && OWN_GROUP);
  const child = execa(command, args, {
    cwd,
    reject: false,
    detached: ownGroup,
    env: { ...options.env, ...(git && ownGroup ? { GIT_TERMINAL_PROMPT: "0" } : {}) },
    ...(git ? {} : { maxBuffer: 16 * 1024 * 1024 }),
  });
  const kill = () => {
    if (!ownGroup || !killGroup(child.pid)) child.kill("SIGKILL");
    // A hook can pass these pipes to a detached process outside the group. Do not wait for that process.
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  let timedOut = false;
  const timer =
    timeout === null
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          kill();
        }, timeout);
  signal?.addEventListener("abort", kill, { once: true });
  try {
    const r = await child;
    signal?.throwIfAborted();
    return { r, timedOut };
  } finally {
    signal?.removeEventListener("abort", kill);
    clearTimeout(timer);
  }
}

/** The last fetch queued of each repository, by its common git folder. */
const fetches = new Map<string, Promise<unknown>>();

/** The folder holding the refs `cwd` fetches into, which a repository's worktrees share. */
function repositoryOf(cwd: string): string {
  const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const dot = join(dir, ".git");
    const gitDir =
      linkedGitDir(dir) ?? (lstatSync(dot, { throwIfNoEntry: false })?.isDirectory() ? dot : null);
    if (gitDir !== null) {
      const common = join(gitDir, "commondir");
      return real(existsSync(common) ? resolve(gitDir, readFileSync(common, "utf8").trim()) : gitDir);
    }
    // A bare repository, or no repository at all: git says which.
    if (dirname(dir) === dir) return real(resolve(cwd));
  }
}

/** Runs `work` once everything queued before it under `key` has ended. */
function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const result = (fetches.get(key) ?? Promise.resolve()).then(work);
  const ended = result.then(
    () => {},
    () => {},
  );
  fetches.set(key, ended);
  void ended.then(() => {
    if (fetches.get(key) === ended) fetches.delete(key);
  });
  return result;
}

/** Thin wrapper over the git CLI (decision: no abstraction layer; worktrees are native to git). */
export class Git {
  constructor(
    private readonly cwd: string,
    private readonly options: {
      /** How long a fetch may take; the remote command timeout otherwise. */
      fetchTimeoutMs?: number;
      /** How long any command talking to a remote may take (FIX-223); by default 10 minutes, 1 for a query. */
      remoteTimeoutMs?: number;
      /** How long a command that does not talk to a remote may take; by default 10 minutes. */
      localTimeoutMs?: number;
    } = {},
  ) {}

  async run(...args: string[]): Promise<string> {
    if (args[0] === "push") assertRemoteWrite("push");
    const refused = unsafePush(args);
    if (refused) throw new Error(refused);
    const { r, timedOut } = await this.exec(args);
    if (timedOut) throw new Error(`git ${commandOf(args).command} timed out`);
    if (r.failed) throw r;
    return r.stdout.trim();
  }

  async tryRun(...args: string[]): Promise<{ ok: boolean; out: string }> {
    const refused = (args[0] === "push" ? remoteRefusal("push") : null) ?? unsafePush(args);
    if (refused) return { ok: false, out: refused };
    const { r, timedOut } = await this.exec(args);
    if (timedOut) return { ok: false, out: `git ${commandOf(args).command} timed out` };
    return { ok: r.exitCode === 0, out: `${r.stdout}\n${r.stderr}`.trim() };
  }

  /** How long `args` may run: a local command has a deadline too, so one the runner abandoned cannot run on. */
  private timeoutOf(args: readonly string[]): number {
    const kind = remoteKind(args);
    if (kind === null) return this.options.localTimeoutMs ?? LOCAL_TIMEOUT_MS;
    if (commandOf(args).command === "fetch" && this.options.fetchTimeoutMs !== undefined)
      return this.options.fetchTimeoutMs;
    return this.options.remoteTimeoutMs ?? (kind === "query" ? QUERY_TIMEOUT_MS : TRANSFER_TIMEOUT_MS);
  }

  private once(args: string[], env?: NodeJS.ProcessEnv) {
    return runBoundedCommand("git", args, {
      cwd: this.cwd,
      timeout: this.timeoutOf(args),
      signal: gitSignal.getStore(),
      git: true,
      env,
    });
  }

  /**
   * Runs git. Fetches of one repository run one at a time, and one that meets a ref locked or moved by a fetch from
   * outside this process is tried again (FIX-178).
   */
  private async exec(args: string[]) {
    if (commandOf(args).command !== "fetch") return this.once(args);
    return inTurn(repositoryOf(this.cwd), async () => {
      let r = await this.once(args);
      for (const wait of LOCKED_REF_RETRY_MS) {
        if (r.timedOut || !r.r.failed || !r.r.stderr.includes("cannot lock ref")) break;
        await new Promise((done) => setTimeout(done, wait));
        r = await this.once(args);
      }
      return r;
    });
  }

  async head(): Promise<string> {
    return this.run("rev-parse", "HEAD");
  }

  async defaultBranch(): Promise<string> {
    const r = await this.tryRun("symbolic-ref", "--short", "refs/remotes/origin/HEAD");
    return r.ok ? r.out.replace(/^origin\//, "") : "main";
  }

  async isClean(): Promise<boolean> {
    return (await this.run("status", "--porcelain")) === "";
  }

  /** Create an isolated worktree on a new branch for one card. */
  async addWorktree(path: string, branch: string, base: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) await this.tryRun("worktree", "remove", "--force", path);
    await this.tryRun("branch", "-D", branch);
    await this.run("worktree", "add", "-b", branch, path, base);
  }

  /**
   * Remove a worktree whose work is kept, recording it first. The heart's process can end in the middle (a drain
   * restart), leaving a worktree that still opens but misses files: committing it would record their deletion. What
   * git does not remove of a worktree is removed here, so the record never stays on a folder another worktree could be
   * added into. A folder that was never a linked worktree is left to git.
   */
  async removeWorktree(path: string): Promise<void> {
    const worktree = resolve(this.cwd, path);
    const linked = linkedGitDir(worktree) !== null || removalCutShort(worktree);
    if (linked) {
      const gitFile = identityOf(join(worktree, ".git"));
      writeFileSync(
        removalRecord(worktree),
        `${identityOf(worktree)?.inode}:${gitFile?.inode ?? ""}:${gitFile?.written ?? ""}`,
      );
    }
    await this.tryRun("worktree", "remove", "--force", worktree);
    if (linked) rmSync(worktree, { recursive: true, force: true, maxRetries: 3 });
    await this.tryRun("worktree", "prune");
    rmSync(removalRecord(worktree), { force: true });
  }

  /** The worktrees of this repository that have `branch` checked out, as absolute paths. */
  async worktreesHolding(branch: string): Promise<string[]> {
    const r = await this.tryRun("worktree", "list", "--porcelain");
    if (!r.ok) return [];
    const holders: string[] = [];
    let path: string | null = null;
    for (const line of r.out.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
      else if (line === `branch refs/heads/${branch}` && path !== null) holders.push(path);
    }
    return holders;
  }

  /** Whether `path` is a worktree of this repository that git can read. */
  async ownsWorktree(path: string): Promise<boolean> {
    if (linkedGitDir(path) === null || brokenWorktree(path)) return false;
    const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    const mine = await this.tryRun(...args);
    const theirs = await new Git(path).tryRun(...args);
    return mine.ok && theirs.ok && realpathSync(mine.out) === realpathSync(theirs.out);
  }

  /**
   * Leave this worktree for the card's next run, once its work is kept: detached, so its branch is free for any other
   * checkout, and holding only tracked files and installed dependencies.
   */
  async rest(): Promise<void> {
    await this.detach();
    await this.removeUntracked();
    const dir = await this.run("rev-parse", "--absolute-git-dir");
    writeFileSync(join(dir, RESTED), `${await this.head()}\n`);
  }

  /** Detach HEAD where it is, leaving any rebase or merge and every uncommitted change: keep the work first. */
  async detach(): Promise<void> {
    rmSync(join(await this.run("rev-parse", "--absolute-git-dir"), RESTED), { force: true });
    const op = await this.operation();
    if (op !== null) await this.run(op, "--abort");
    // A removal cut short may have deleted part of the installed dependencies: drop them all, to be installed again,
    // while the record still says so. Before the checkout, which then brings back any the project tracks.
    if (removalCutShort(this.cwd)) removeDependencies(this.cwd);
    await this.run("checkout", "-f", "--detach", "HEAD");
    // The folder is whole again: what is done in it from here on is work to keep, whatever a removal left before.
    rmSync(removalRecord(this.cwd), { force: true });
  }

  /**
   * Switch a detached worktree to `branch` (made anew from `base` when given), leaving it as a new checkout would be,
   * except for the ignored `node_modules` folders it already has.
   */
  async switchTo(branch: string, base: string | null): Promise<void> {
    await this.run("checkout", "-f", ...(base === null ? [branch] : ["--no-track", "-B", branch, base]));
    await this.removeUntracked();
  }

  private async removeUntracked(): Promise<void> {
    // First what is not ignored (also a `node_modules` this commit does not ignore), then the ignored rest.
    await this.run("clean", "-ffdq");
    await this.run("clean", "-ffdqX", "-e", "!node_modules");
  }

  /** Rested, and untouched since: everything it held was kept when it was left. */
  private async atRest(): Promise<boolean> {
    const file = join(await this.run("rev-parse", "--absolute-git-dir"), RESTED);
    if (!existsSync(file) || readFileSync(file, "utf8").trim() !== (await this.head())) return false;
    return (await this.currentBranch()) === null && (await this.operation()) === null && this.isClean();
  }

  /**
   * Keep everything uncommitted in this worktree (FIX-137), so removing it loses nothing: committed on its branch, or
   * (in the middle of a rebase or merge, or when the commit fails) snapshotted on `keptRef(branch)` without touching
   * the worktree. Returns whether there was something to keep; throws when it cannot be kept. One partly removed holds
   * nothing to keep: its work was kept before the removal started.
   */
  async keepWork(message: string, branch?: string): Promise<boolean> {
    if (removalCutShort(this.cwd)) return false;
    // Git walks up from a folder that is no worktree: never keep (or lose) another repository's state.
    if (realpathSync(await this.run("rev-parse", "--show-toplevel")) !== realpathSync(this.cwd))
      throw new Error(`${this.cwd} is not a git worktree`);
    if (await this.atRest()) return false;
    const op = await this.operation();
    const on = await this.currentBranch();
    const name = branch ?? on ?? `detached/${basename(this.cwd)}`;
    const concluding = op === "merge" && (await this.resolvedMerge());
    if (op !== null && !concluding) return this.snapshot(name, op);
    if (!on) {
      if ((await this.isClean()) && (await this.isAncestor("HEAD", name))) return false;
      if (!(await this.isAncestor(name, "HEAD"))) return this.snapshot(name, op);
    }
    try {
      let committed: boolean;
      if (concluding) {
        await this.run("add", "-A");
        await this.run("commit", "-m", message);
        committed = true;
      } else committed = await this.commitAll(message);
      if (!on) await this.run("update-ref", `refs/heads/${name}`, "HEAD");
      return committed || !on;
    } catch {
      // A hook, a lock or a missing identity refused the commit: the ref takes the work instead.
      return this.snapshot(name, op);
    }
  }

  /** The work kept on the branch's ref, or null. */
  async readKept(branch: string): Promise<KeptWork | null> {
    const ref = keptRef(branch);
    const r = await this.tryRun("log", "-1", "--format=%b", ref, "--");
    if (!r.ok) return null;
    try {
      const note = SnapshotNote.safeParse(JSON.parse(r.out));
      return note.success ? { ...note.data, ref } : null;
    } catch {
      // Not a note boros wrote: the ref stays for a person to read, and nothing is restored from it.
      return null;
    }
  }

  /** The kept work was given back: it moves out of the way of the next run, and stays readable. */
  async retireKept(branch: string): Promise<void> {
    const sha = await this.tryRun("rev-parse", "--verify", "--quiet", keptRef(branch));
    if (!sha.ok) return;
    await this.run("update-ref", `refs/boros/used/${branch}`, sha.out);
    await this.run("update-ref", "-d", keptRef(branch));
  }

  /** The commits being combined now (all HEAD when no operation is under way). */
  async sides(): Promise<Sides> {
    const op = await this.operation();
    const rev = (name: string) => this.run("rev-parse", "--verify", name);
    const head = await rev("HEAD");
    const none = { main: head, card: head, base: head };
    if (op === null) return none;
    if (op === "merge") {
      const main = await rev("MERGE_HEAD");
      return { main, card: head, base: await this.run("merge-base", head, main) };
    }
    const picked = op === "rebase" ? "REBASE_HEAD" : "CHERRY_PICK_HEAD";
    const card = await this.tryRun("rev-parse", "--verify", "--quiet", picked);
    return card.ok ? { main: head, card: card.out, base: await rev(`${card.out}^`) } : none;
  }

  private async operation(): Promise<Operation | null> {
    const dir = await this.run("rev-parse", "--absolute-git-dir");
    if (existsSync(join(dir, "rebase-merge")) || existsSync(join(dir, "rebase-apply"))) return "rebase";
    if (existsSync(join(dir, "MERGE_HEAD"))) return "merge";
    return existsSync(join(dir, "CHERRY_PICK_HEAD")) ? "cherry-pick" : null;
  }

  /** The branch checked out, or being rebased; null on a detached HEAD. */
  private async currentBranch(): Promise<string | null> {
    const r = await this.tryRun("symbolic-ref", "--quiet", "--short", "HEAD");
    if (r.ok) return r.out;
    const dir = await this.run("rev-parse", "--absolute-git-dir");
    const head = join(dir, "rebase-merge", "head-name");
    if (!existsSync(head)) return null;
    const name = readFileSync(head, "utf8").trim();
    return name.startsWith("refs/heads/") ? name.slice("refs/heads/".length) : null;
  }

  private async isAncestor(commit: string, of: string): Promise<boolean> {
    return (await this.tryRun("merge-base", "--is-ancestor", commit, of)).ok;
  }

  /** A merge with every conflict resolved and staged, no marker left: committing it concludes it. */
  private async resolvedMerge(): Promise<boolean> {
    if ((await this.run("ls-files", "-u")) !== "") return false;
    const changed = (await this.run("diff", "--cached", "--name-only", "-z", "HEAD"))
      .split("\0")
      .filter((f) => f !== "");
    if (changed.length === 0) return true;
    const files = changed.map((f) => `:(literal)${f}`);
    return !(await this.tryRun("grep", "--cached", "-qE", "^(<{7}|>{7})( |$)", "--", ...files)).ok;
  }

  /** Conflicted paths still as git left them: with markers, one side deleted, or one side's content untouched. */
  private async conflictState(): Promise<{ undecided: string[]; unmerged: string[] }> {
    const stages = new Map<string, Map<string, string>>();
    for (const entry of (await this.run("ls-files", "-u", "-z")).split("\0")) {
      const [info, path] = entry.split("\t");
      const [, sha, stage] = (info ?? "").split(" ");
      if (!path || !sha || !stage) continue;
      stages.set(path, (stages.get(path) ?? new Map()).set(stage, sha));
    }
    const out: string[] = [];
    for (const [path, shas] of stages) {
      const file = join(this.cwd, path);
      const ours = shas.get("2");
      const theirs = shas.get("3");
      if (!ours || !theirs || !existsSync(file) || CONFLICT_MARKER.test(readFileSync(file, "utf8"))) {
        out.push(path);
        continue;
      }
      const now = await this.run("hash-object", `--path=${path}`, "--", path);
      if (now === ours || now === theirs) out.push(path);
    }
    return { undecided: out, unmerged: [...stages.keys()] };
  }

  /** Commit the worktree's content on the branch's kept ref, leaving the index, HEAD and files as they are. */
  private async snapshot(branch: string, op: Operation | null): Promise<true> {
    const dir = await this.run("rev-parse", "--absolute-git-dir");
    const index = join(dir, "boros-keep-index");
    const env = { GIT_INDEX_FILE: index };
    let tree: string;
    try {
      if (existsSync(join(dir, "index"))) copyFileSync(join(dir, "index"), index);
      const add = await this.once(["add", "-A"], env);
      if (add.r.failed) throw add.r;
      const write = await this.once(["write-tree"], env);
      if (write.r.failed) throw write.r;
      tree = write.r.stdout.trim();
    } finally {
      rmSync(index, { force: true });
    }
    const sides = await this.sides();
    const note = SnapshotNote.parse({ op, sides, ...(await this.conflictState()) });
    const previous = await this.tryRun("rev-parse", "--verify", "--quiet", keptRef(branch));
    // The work kept before stays reachable, as a parent.
    const parents = new Set([sides.main, sides.card, sides.base, ...(previous.ok ? [previous.out] : [])]);
    const commit = await this.run(
      "commit-tree",
      tree,
      ...[...parents].flatMap((p) => ["-p", p]),
      "-m",
      `boros: unfinished work of ${branch}`,
      "-m",
      JSON.stringify(note),
    );
    await this.run("update-ref", keptRef(branch), commit);
    return true;
  }

  /**
   * Bring a checkout someone else owns up to origin's default branch (FIX-212): a fast-forward only, and only when it
   * is on that branch and clean. It never switches branches, overwrites a file or runs the repository's hooks.
   */
  async followOrigin({ fetch = true }: { fetch?: boolean } = {}): Promise<Followed> {
    if (!(await this.tryRun("remote", "get-url", "origin")).ok) return { kind: "no_origin" };
    const main = await this.defaultBranch();
    const fetched = fetch ? await this.tryRun("fetch", "origin") : null;
    const target = `refs/remotes/origin/${main}`;
    if (!(await this.tryRun("rev-parse", "--verify", "--quiet", target)).ok)
      return { kind: "no_branch", main };
    const branch = await this.currentBranch();
    const behind = Number(await this.run("rev-list", "--count", `HEAD..${target}`));
    type Stuck = Extract<Followed, { kind: "stuck" }>;
    const stuck = (reason: Stuck["reason"], detail?: string): Stuck => ({
      kind: "stuck",
      reason,
      main,
      branch,
      behind,
      ...(detail ? { detail: detail.split("\n")[0] } : {}),
      ...(fetched && !fetched.ok ? { unfetched: true } : {}),
    });
    if (branch !== main) return stuck("branch");
    if (!(await this.isClean())) return stuck("changes");
    if (behind > 0) {
      const merged = await this.tryRun(
        "-c",
        "core.hooksPath=/dev/null",
        "merge",
        "--ff-only",
        // A fast-forward silently replaces an ignored file (a local .env the branch now tracks) without this.
        "--no-overwrite-ignore",
        target,
      );
      if (!merged.ok)
        return (await this.isAncestor("HEAD", target)) ? stuck("refused", merged.out) : stuck("diverged");
    }
    if (fetched && !fetched.ok) return { ...stuck("fetch_failed", fetched.out), behind: 0 };
    return { kind: "current" };
  }

  async commitAll(message: string): Promise<boolean> {
    await this.run("add", "-A");
    if ((await this.run("status", "--porcelain")) === "") return false;
    await this.run("commit", "-m", message);
    return true;
  }

  /**
   * Push a branch. `rewritten` allows a branch whose history was rewritten (a rebase), but only over the remote
   * state last fetched (`--force-with-lease`); a plain force push is never made (see unsafePush).
   */
  async push(branch: string, { rewritten = false }: { rewritten?: boolean } = {}): Promise<void> {
    await this.run("push", ...(rewritten ? ["--force-with-lease"] : []), "-u", "origin", branch);
  }

  /**
   * Make concurrent appends to a file merge without conflicts, using git's built-in union driver. The attribute
   * lives in the repository's local `info/attributes`, never in the project's committed files.
   */
  async unionMerge(file: string): Promise<void> {
    const common = await this.run("rev-parse", "--path-format=absolute", "--git-common-dir");
    const attributes = join(common, "info", "attributes");
    const line = `${file} merge=union`;
    const current = existsSync(attributes) ? readFileSync(attributes, "utf8") : "";
    if (current.split("\n").includes(line)) return;
    mkdirSync(dirname(attributes), { recursive: true });
    writeFileSync(attributes, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
  }

  /**
   * Bring the branch up to date with its base. Returns false (and aborts) on a conflict. A branch that holds merge
   * commits gets the base merged into it instead of being rebased: a rebase drops those merges, and with them the
   * conflicts they resolved.
   */
  async rebase(base: string): Promise<boolean> {
    if ((await this.tryRun("merge-base", "--is-ancestor", base, "HEAD")).ok) return true;
    const merged = (await this.run("rev-list", "--merges", "--max-count=1", `${base}..HEAD`)) !== "";
    const r = merged
      ? await this.tryRun("merge", "--no-ff", "--no-edit", base)
      : await this.tryRun("rebase", base);
    if (!r.ok) await this.tryRun(merged ? "merge" : "rebase", "--abort");
    return r.ok;
  }

  async changedFiles(base: string): Promise<string[]> {
    const out = await this.run("diff", "--name-only", `${base}...HEAD`);
    return out ? out.split("\n") : [];
  }

  /** The branch's own change of one file since it left `base` (unified diff, empty when unchanged). */
  async fileDiff(base: string, file: string): Promise<string> {
    return this.run("diff", "--no-color", "--no-ext-diff", `${base}...HEAD`, "--", file);
  }

  /** The commits on the branch since `base` whose subject is exactly `subject`, newest first. */
  async commitsWithSubject(base: string, subject: string): Promise<string[]> {
    const out = await this.run("log", "--format=%H %s", `${base}..HEAD`);
    return out
      .split("\n")
      .filter((l) => l.slice(l.indexOf(" ") + 1) === subject)
      .map((l) => l.slice(0, l.indexOf(" ")));
  }

  /** What one commit changed in one file (unified diff against its first parent). */
  async commitDiff(sha: string, file: string): Promise<string> {
    return this.run("show", "--no-color", "--no-ext-diff", "--format=", sha, "--", file);
  }

  async diffStat(base: string): Promise<string> {
    return this.run("diff", "--stat", `${base}...HEAD`);
  }
}
