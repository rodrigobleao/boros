import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execa } from "execa";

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

/** Thin wrapper over the git CLI (decision: no abstraction layer; worktrees are native to git). */
export class Git {
  constructor(private readonly cwd: string) {}

  async run(...args: string[]): Promise<string> {
    const refused = unsafePush(args);
    if (refused) throw new Error(refused);
    const { stdout } = await execa("git", args, { cwd: this.cwd });
    return stdout.trim();
  }

  async tryRun(...args: string[]): Promise<{ ok: boolean; out: string }> {
    const refused = unsafePush(args);
    if (refused) return { ok: false, out: refused };
    const r = await execa("git", args, { cwd: this.cwd, reject: false });
    return { ok: r.exitCode === 0, out: `${r.stdout}\n${r.stderr}`.trim() };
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

  async removeWorktree(path: string): Promise<void> {
    await this.tryRun("worktree", "remove", "--force", path);
    await this.tryRun("worktree", "prune");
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
