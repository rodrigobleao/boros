import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, CardStatus, type Project } from "@boros/shared";
import { z } from "zod";
import { type CheckState, MemoryBackend } from "../../src/core/backend";
import { GitHub } from "../../src/github/github";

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

  /** A new folder next to the repositories, for work on a clone; the caller removes it. */
  scratch(): string {
    return mkdtempSync(join(this.root, "scratch-"));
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
    const scratch = this.repos.scratch();
    try {
      const clone = join(scratch, "clone");
      git(this.repos.path(repo.github), "clone", "-q", ".", clone);
      git(clone, "merge", "--squash", `origin/${open.branch}`);
      git(clone, "commit", "-qm", title ?? card.title);
      git(clone, "push", "-q", "origin", "main");
    } finally {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
    await super.merge(project, card, pr);
  }
}

const GitHubState = z.object({
  cards: z.array(z.tuple([z.string(), Card])),
  prs: z.array(
    z.object({
      card: z.string(),
      branch: z.string(),
      number: z.number(),
      merged: z.boolean(),
      closed: z.boolean().optional(),
    }),
  ),
  comments: z.array(z.object({ card: z.string(), body: z.string() })),
  history: z.array(z.object({ card: z.string(), status: CardStatus })),
  checked: z.number(),
});
export type GitHubState = z.infer<typeof GitHubState>;

export function readGitHubState(file: string): GitHubState {
  if (!existsSync(file)) return { cards: [], prs: [], comments: [], history: [], checked: 0 };
  return GitHubState.parse(JSON.parse(readFileSync(file, "utf8")));
}

/**
 * GitHub that outlives the process of the heart, as the real one does: every change is written to a file before the
 * call answers, in one rename so that a process killed at any moment leaves a whole file behind.
 */
export class PersistedGitHubBackend extends FakeGitHubBackend {
  constructor(
    repos: FakeRepos,
    private readonly file: string,
    private readonly hold: {
      /** CI never finishes: the merge that waits for it stays in flight. */
      checks?: boolean;
      /** A comment is posted and its call never answers. */
      comments?: boolean;
    } = {},
  ) {
    super(repos);
    const state = readGitHubState(file);
    this.cards = new Map(state.cards);
    this.prs = state.prs;
    this.comments = state.comments;
    this.history.push(...state.history);
    this.checked = state.checked;
  }

  private save(): void {
    const state: GitHubState = {
      cards: [...this.cards],
      prs: this.prs,
      comments: this.comments,
      history: this.history,
      checked: this.checked,
    };
    writeFileSync(`${this.file}.next`, JSON.stringify(state));
    renameSync(`${this.file}.next`, this.file);
  }

  override async createCard(project: Project, card: Card): Promise<Card> {
    const created = await super.createCard(project, card);
    this.save();
    return created;
  }

  override async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    await super.setStatus(project, card, status);
    this.save();
  }

  override async updateCard(project: Project, card: Card): Promise<void> {
    await super.updateCard(project, card);
    this.save();
  }

  override async comment(project: Project, card: Card, body: string): Promise<void> {
    await super.comment(project, card, body);
    this.save();
    if (this.hold.comments) await new Promise<never>(() => {});
  }

  override async openPullRequest(project: Project, card: Card, branch: string) {
    const pr = await super.openPullRequest(project, card, branch);
    this.save();
    return pr;
  }

  override async checks(): Promise<CheckState> {
    const state = await super.checks();
    this.save();
    return this.hold.checks ? "pending" : state;
  }

  override async merge(project: Project, card: Card, pr: number, title?: string): Promise<void> {
    await super.merge(project, card, pr, title);
    this.save();
  }

  override async closePullRequests(project: Project, card: Card): Promise<number[]> {
    const closed = await super.closePullRequests(project, card);
    this.save();
    return closed;
  }
}
