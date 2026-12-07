import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Card, CardStatus, Project } from "@boros/shared";
import { type CheckState, MemoryBackend } from "../../src/core/backend";
import { GitHub } from "../../src/github/github";
import { tempDir } from "../temp";

const OWNER = "e2e";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
}

/** GitHub's repositories as bare git repositories in a local folder. */
export class FakeRepos {
  constructor(private readonly root: string) {}

  /** The bare repository behind `owner/name`. */
  path(fullName: string): string {
    return join(this.root, `${fullName}.git`);
  }

  /**
   * The client the heart provisions with. Only the two calls provisioning makes are replaced: any other would try
   * the network, which the suite blocks, and fail.
   */
  client(): GitHub {
    return Object.assign(GitHub.withToken("offline"), {
      createPrivateRepo: async (name: string): Promise<string> => this.create(`${OWNER}/${name}`),
      cloneUrl: (fullName: string): string => this.path(fullName),
    });
  }

  /** A repository with a first commit on main, as GitHub's `auto_init` leaves it. */
  private create(fullName: string): string {
    const bare = this.path(fullName);
    if (existsSync(bare)) throw new Error(`repository ${fullName} already exists`);
    mkdirSync(bare, { recursive: true });
    git(bare, "init", "-q", "--bare", "-b", "main");
    const tree = execFileSync("git", ["mktree"], { cwd: bare, input: "" }).toString().trim();
    git(bare, "update-ref", "refs/heads/main", git(bare, "commit-tree", tree, "-m", "Initial commit"));
    return fullName;
  }
}

/** The in-memory backend, with checks that pass and merges that really land in the bare repository. */
export class FakeGitHubBackend extends MemoryBackend {
  /** Every status each card was given, in order. */
  readonly history: Array<{ card: string; status: CardStatus }> = [];
  checked = 0;

  constructor(private readonly repos: FakeRepos) {
    super();
  }

  override async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    this.history.push({ card: card.id, status });
    await super.setStatus(project, card, status);
  }

  override async checks(): Promise<CheckState> {
    this.checked++;
    return "success";
  }

  override async merge(project: Project, card: Card, pr: number, title?: string): Promise<void> {
    const open = this.prs.find((p) => p.number === pr);
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!open || !repo) throw new Error(`no pull request ${pr} for ${card.id}`);
    const clone = join(tempDir("e2e-merge"), "clone");
    git(this.repos.path(repo.github), "clone", "-q", ".", clone);
    git(clone, "merge", "--squash", `origin/${open.branch}`);
    git(clone, "commit", "-qm", title ?? card.title);
    git(clone, "push", "-q", "origin", "main");
    await super.merge(project, card, pr);
  }
}
