import { existsSync } from "node:fs";
import { Git } from "../git";
import type { SpecPresence } from "./preflight";

/** How long a spec found missing stays so before it is checked again. */
export const SPEC_RECHECK_MS = 60_000;

/**
 * Whether `dir` is on the repository's default branch: `origin/<default>` when the clone has it (a docs pull request
 * merges there; fetched first when the folder is not there yet, since nothing else may fetch a clone whose only cards
 * wait), the local default branch otherwise. False when the clone or the folder is missing.
 */
export async function specOnDefaultBranch(repoPath: string, dir: string): Promise<boolean> {
  if (!existsSync(repoPath)) return false;
  const git = new Git(repoPath);
  const branch = await git.defaultBranch();
  const remote = `refs/remotes/origin/${branch}`;
  const tracked = (await git.tryRun("rev-parse", "--verify", "--quiet", remote)).ok;
  const has = async (): Promise<boolean> =>
    (await git.tryRun("cat-file", "-e", `${tracked ? remote : branch}:${dir}`)).ok;
  if (await has()) return true;
  if (!tracked) return false;
  // A failed fetch (offline) leaves the ref as it was: the spec stays missing until the next check.
  await git.tryRun("fetch", "origin", branch);
  return has();
}

export interface SpecGateOptions {
  /** Whether the spec folder is on the repository's default branch. */
  check: (repoPath: string, dir: string) => Promise<boolean>;
  /** Called when a check changes what the gate knows, so the scheduler looks again. */
  settled: () => void;
  now: () => number;
  problem: (e: unknown, where: string) => void;
  recheckMs?: number;
}

/**
 * The start gate of spec-backed cards (ADR 0036): whether each spec folder is on its repository's default branch. The
 * scheduler asks synchronously; an unknown or stale answer starts one check in the background, and the card waits
 * until it settles. A merged spec stays merged; a missing one is checked again after `recheckMs`.
 */
export class SpecGate {
  private readonly known = new Map<string, { merged: boolean; at: number }>();
  private readonly checking = new Map<string, Promise<void>>();

  constructor(private readonly o: SpecGateOptions) {}

  presence(repoPath: string, dir: string): SpecPresence {
    const key = `${repoPath}\n${dir}`;
    const found = this.known.get(key);
    if (found?.merged) return "merged";
    const stale = !found || this.o.now() - found.at >= (this.o.recheckMs ?? SPEC_RECHECK_MS);
    if (stale && !this.checking.has(key)) this.start(key, repoPath, dir, found?.merged);
    return found ? "missing" : "unknown";
  }

  /** Settles when every check under way has (tests, and a caller that wants the fresh answer). */
  async idle(): Promise<void> {
    while (this.checking.size > 0) await Promise.all([...this.checking.values()]);
  }

  private start(key: string, repoPath: string, dir: string, before: boolean | undefined): void {
    const run = this.o
      .check(repoPath, dir)
      .catch((e: unknown) => {
        // Fail closed: a spec that cannot be read is not on the default branch yet.
        this.o.problem(e, `checking whether ${dir} is on the default branch of ${repoPath}`);
        return false;
      })
      .then((merged) => {
        this.known.set(key, { merged, at: this.o.now() });
        if (merged !== before) this.o.settled();
      })
      .finally(() => this.checking.delete(key));
    this.checking.set(key, run);
  }
}
