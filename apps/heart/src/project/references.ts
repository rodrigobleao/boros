import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Reference } from "@boros/shared";
import { Git } from "../git";

/**
 * Read-only checkouts of reference implementations (strike, milk), one folder per repository and commit, so
 * the same port can be reproduced. Agents read them; nothing is ever pushed from them.
 */
export class References {
  constructor(
    private readonly root: string,
    /** Clone URL for a GitHub repository; overridable for tests. */
    private readonly url: (github: string) => string = (g) => `https://github.com/${g}.git`,
  ) {}

  private repoDir(github: string): string {
    return join(this.root, github.replace("/", "__"));
  }

  dir(github: string, sha: string): string {
    return join(this.root, `${github.replace("/", "__")}@${sha.slice(0, 12)}`);
  }

  /** Clone (or update) the repository and resolve a ref to a commit SHA. */
  async resolve(github: string, ref = "HEAD"): Promise<string> {
    mkdirSync(this.root, { recursive: true });
    const mirror = this.repoDir(github);
    if (!existsSync(mirror))
      await new Git(this.root).run("clone", "--quiet", "--no-checkout", this.url(github), mirror);
    else await new Git(mirror).tryRun("fetch", "--quiet", "origin");
    const git = new Git(mirror);
    const candidates = ref === "HEAD" ? ["origin/HEAD", "HEAD"] : [`origin/${ref}`, ref];
    for (const c of candidates) {
      const r = await git.tryRun("rev-parse", "--verify", `${c}^{commit}`);
      if (r.ok) return r.out.split("\n")[0] ?? "";
    }
    throw new Error(`cannot resolve ${ref} in ${github}`);
  }

  /** A checkout of the repository at the given commit. Returns its folder. */
  async checkout(github: string, sha: string): Promise<string> {
    const dir = this.dir(github, sha);
    if (existsSync(dir)) return dir;
    await this.resolve(github, sha);
    await new Git(this.repoDir(github)).run("worktree", "add", "--detach", dir, sha);
    return dir;
  }

  async checkoutAll(refs: Reference[]): Promise<Array<Reference & { dir: string }>> {
    const out = [];
    for (const r of refs) out.push({ ...r, dir: await this.checkout(r.github, r.sha) });
    return out;
  }
}
