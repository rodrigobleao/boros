import type { Card, CardStatus, Project } from "@boros/shared";
import {
  BOARD_FIELDS,
  type BoardFieldKey,
  type BoardValues,
  boardValuesFor,
  cardIdOfTitle,
  cardToIssue,
  isBorosLabel,
  issueStateFor,
  issueToCard,
  issueTypeFor,
  labelsFor,
} from "./cards";
import type { Board, GitHubIssues, RawIssue } from "./port";

/** What the store tells the heart. */
export interface CardStoreHooks {
  /** A problem the user must fix (a heart.problem notification). */
  problem?: (title: string, body: string) => void;
  /** A project's boros labels were moved to native fields: one digest entry. */
  migrated?: (project: string, summary: string) => void;
}

/** What a conditional request on a project's cards told. */
export interface CardChanges {
  /** False when no repository's issues changed since the ETags sent. */
  changed: boolean;
  /** Repository (`owner/name`) → ETag to send next time. */
  etags: Record<string, string>;
  /** The longest `x-poll-interval` GitHub asked for, in seconds; null when it asked none. */
  pollSeconds: number | null;
}

/** The token cannot read a migrated project's board. */
export class ProjectScopeMissingError extends Error {
  constructor(project: string) {
    super(
      `project ${project} keeps its cards on a GitHub board, but the gh token lacks the project scope: run \`gh auth refresh -s project\``,
    );
    this.name = "ProjectScopeMissingError";
  }
}

/** A card's issue, as dependencies and the board need it. */
interface Located {
  repo: string;
  number: number;
  databaseId: number;
  nodeId: string;
}

/** While the scope is missing, look again at most this often (the user may refresh the token meanwhile). */
const SCOPE_RECHECK_MS = 10 * 60 * 1000;

const FENCE = "```boros-card\n";

/** Where `changes` keeps the board and issue-count fingerprint among the ETags (no repository is named so). */
const FINGERPRINT = "#cards";

export function boardTitle(project: Pick<Project, "slug">): string {
  return `boros: ${project.slug}`;
}

function ownerOf(repo: string): string {
  const owner = repo.split("/")[0];
  if (!owner) throw new Error(`invalid repo: ${repo}`);
  return owner;
}

function repoOf(project: Project, card: Card): string {
  const repo = project.repos.find((r) => r.name === card.repo);
  if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
  return repo.github;
}

/**
 * Cards as GitHub issues (ADR 0037). With the project scope, status, priority and backlog lane are single-select
 * fields on one private board per project, the version is the milestone, dependencies are native issue
 * dependencies and done/cancelled are closing reasons; a project still on boros labels is migrated the first time
 * its cards are listed. Without the scope, projects not migrated yet keep working on labels.
 */
export class GitHubCards {
  private scope: { ok: boolean; at: number } | null = null;
  private warned = false;
  /** Projects whose labels are known to be gone. */
  private readonly migrated = new Set<string>();
  private readonly boards = new Map<string, Board>();
  /** Per project: card id → its issue. */
  private readonly index = new Map<string, Map<string, Located>>();
  private readonly milestoneNumbers = new Map<string, Map<string, number>>();
  private readonly types = new Map<string, string[]>();

  constructor(
    private readonly gh: GitHubIssues,
    private readonly hooks: CardStoreHooks = {},
    private readonly now: () => number = () => Date.now(),
  ) {}

  async listCards(project: Project): Promise<Card[]> {
    if (!(await this.hasScope())) return this.readLabels(project);
    const board = await this.board(project);
    await this.migrate(project, board);
    return this.readNative(project, board);
  }

  /**
   * Whether the project's issues changed since `etags` (repository → ETag), with one conditional request per
   * repository. Unchanged repositories cost no rate limit.
   */
  async changes(project: Project, etags: Record<string, string>): Promise<CardChanges> {
    let changed = false;
    let pollSeconds: number | null = null;
    const next: Record<string, string> = {};
    for (const r of project.repos) {
      const v = await this.gh.issuesVersion(r.github, etags[r.github] ?? null);
      if (v.changed) changed = true;
      if (v.etag) next[r.github] = v.etag;
      if (v.pollSeconds !== null) pollSeconds = Math.max(pollSeconds ?? 0, v.pollSeconds);
    }
    // The ETag misses board moves (status is a board field) and deleted issues: their fingerprint tells.
    const board = (await this.hasScope()) ? await this.board(project) : null;
    const fingerprint = await this.gh.cardsFingerprint(
      project.repos.map((r) => r.github),
      board?.id ?? null,
    );
    if (etags[FINGERPRINT] !== fingerprint) changed = true;
    next[FINGERPRINT] = fingerprint;
    return { changed, etags: next, pollSeconds };
  }

  async createCard(project: Project, card: Card): Promise<Card> {
    const repo = repoOf(project, card);
    if (!(await this.hasScope())) {
      this.refuseMigrated(project);
      const issue = cardToIssue(card);
      for (const l of issue.labels) await this.gh.ensureLabel(repo, l);
      const created = await this.gh.createIssue(repo, { ...issue, milestone: null, type: null });
      return { ...card, issue: { number: created.number, url: created.url } };
    }
    const board = await this.board(project);
    const { resolved, unresolved } = await this.resolveDeps(project, board, card.dependsOn);
    const issue = cardToIssue(card, { kind: "native", unresolvedDeps: unresolved });
    const types = await this.issueTypes(ownerOf(repo));
    const type = issueTypeFor(card.type);
    const created = await this.gh.createIssue(repo, {
      title: issue.title,
      body: issue.body,
      labels: [],
      milestone: await this.milestone(repo, card.version),
      type: types.includes(type) ? type : null,
    });
    const located: Located = {
      repo,
      number: created.number,
      databaseId: created.databaseId,
      nodeId: created.nodeId,
    };
    this.projectIndex(project).set(card.id, located);
    await this.setBoard(board, located.nodeId, boardValuesFor(card));
    await this.setDeps(project, located, resolved);
    const state = issueStateFor(card.status);
    if (state.state === "closed") await this.gh.updateIssue(repo, created.number, state);
    return { ...card, issue: { number: created.number, url: created.url } };
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    if (!card.issue) throw new Error(`card ${card.id} has no issue`);
    const repo = repoOf(project, card);
    if (!(await this.hasScope())) {
      this.refuseMigrated(project);
      const issue = cardToIssue(card);
      for (const l of issue.labels) await this.gh.ensureLabel(repo, l);
      await this.gh.updateIssue(repo, card.issue.number, issue);
      return;
    }
    const board = await this.board(project);
    const located = await this.locate(project, board, card.id);
    const { resolved, unresolved } = await this.resolveDeps(project, board, card.dependsOn);
    const issue = cardToIssue(card, { kind: "native", unresolvedDeps: unresolved });
    await this.gh.updateIssue(repo, card.issue.number, {
      title: issue.title,
      body: issue.body,
      milestone: await this.milestone(repo, card.version),
      ...issueStateFor(card.status),
    });
    await this.setBoard(board, located.nodeId, boardValuesFor(card));
    await this.setDeps(project, located, resolved);
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    if (!card.issue) return;
    const repo = repoOf(project, card);
    if (!(await this.hasScope())) {
      this.refuseMigrated(project);
      const labels = labelsFor({ ...card, status });
      for (const l of labels) await this.gh.ensureLabel(repo, l);
      await this.gh.updateIssue(repo, card.issue.number, { labels, ...issueStateFor(status) });
      return;
    }
    const board = await this.board(project);
    const located = await this.locate(project, board, card.id);
    await this.gh.updateIssue(repo, card.issue.number, issueStateFor(status));
    await this.setBoard(board, located.nodeId, boardValuesFor({ ...card, status }));
  }

  // ---------- scope ----------

  private async hasScope(): Promise<boolean> {
    if (this.scope && (this.scope.ok || this.now() - this.scope.at < SCOPE_RECHECK_MS)) return this.scope.ok;
    const scopes = await this.gh.scopes();
    // A token that does not list its scopes (fine-grained) is trusted: GitHub refuses what it cannot do.
    const ok = scopes === null || scopes.includes("project");
    this.scope = { ok, at: this.now() };
    if (ok) this.warned = false;
    else if (!this.warned) {
      this.warned = true;
      this.hooks.problem?.(
        "GitHub token lacks the project scope",
        "boros keeps card status, priority and lane on a GitHub Projects board. Run `gh auth refresh -s project` on the Mac; until then, projects not migrated keep using labels.",
      );
    }
    return ok;
  }

  /** Without the scope, a migrated project cannot be written: labels would come back. */
  private refuseMigrated(project: Project): void {
    if (this.migrated.has(project.slug)) throw new ProjectScopeMissingError(project.slug);
  }

  // ---------- reading ----------

  private async readLabels(project: Project): Promise<Card[]> {
    const cards: Card[] = [];
    for (const r of project.repos) {
      const issues = await this.gh.listIssues(r.github, null);
      // An open card without a status label lives on a board this token cannot read.
      if (
        issues.some(
          (i) =>
            i.state === "open" && i.body.includes(FENCE) && !i.labels.some((l) => l.startsWith("status:")),
        )
      ) {
        this.migrated.add(project.slug);
        throw new ProjectScopeMissingError(project.slug);
      }
      for (const i of issues) {
        const card = issueToCard({ ...rest(i), state_reason: i.stateReason, labels: i.labels });
        if (card && card.project === project.slug) cards.push(card);
      }
    }
    return cards;
  }

  private async readNative(project: Project, board: Board): Promise<Card[]> {
    const all = await this.listAll(project, board);
    const byIssue = new Map<string, string>();
    for (const { repo, issue } of all) {
      const id = cardIdOfTitle(issue.title);
      if (id && issue.body.includes(FENCE)) byIssue.set(`${repo}#${issue.number}`, id);
    }
    const fieldKeys = new Map<string, BoardFieldKey>(
      (Object.keys(BOARD_FIELDS) as BoardFieldKey[]).map((k) => [BOARD_FIELDS[k].name, k]),
    );
    const cards: Card[] = [];
    for (const { issue } of all) {
      const values: Partial<Record<BoardFieldKey, string>> = {};
      for (const [name, value] of Object.entries(issue.boardItem?.values ?? {})) {
        const key = fieldKeys.get(name);
        if (key) values[key] = value;
      }
      const blockedBy = issue.blockedBy.flatMap((b) => {
        const id = byIssue.get(`${b.repo}#${b.number}`) ?? cardIdOfTitle(b.title);
        return id ? [id] : [];
      });
      const card = issueToCard({
        ...rest(issue),
        state_reason: issue.stateReason,
        labels: issue.labels,
        milestone: issue.milestone,
        board: values,
        blockedBy,
      });
      if (card && card.project === project.slug) cards.push(card);
    }
    return cards;
  }

  /** Every issue of the project's repositories, refreshing the card index on the way. */
  private async listAll(project: Project, board: Board): Promise<Array<{ repo: string; issue: RawIssue }>> {
    const all: Array<{ repo: string; issue: RawIssue }> = [];
    for (const r of project.repos)
      for (const issue of await this.gh.listIssues(r.github, board.id)) all.push({ repo: r.github, issue });
    const index = new Map<string, Located>();
    for (const { repo, issue } of all) {
      const id = cardIdOfTitle(issue.title);
      if (id && issue.body.includes(FENCE))
        index.set(id, { repo, number: issue.number, databaseId: issue.databaseId, nodeId: issue.nodeId });
    }
    this.index.set(project.slug, index);
    return all;
  }

  private projectIndex(project: Project): Map<string, Located> {
    let index = this.index.get(project.slug);
    if (!index) {
      index = new Map();
      this.index.set(project.slug, index);
    }
    return index;
  }

  private async locate(project: Project, board: Board, id: string): Promise<Located> {
    const known = this.index.get(project.slug)?.get(id);
    if (known) return known;
    await this.listAll(project, board);
    const found = this.index.get(project.slug)?.get(id);
    if (!found) throw new Error(`card ${id} has no issue in project ${project.slug}`);
    return found;
  }

  // ---------- writing ----------

  private async resolveDeps(
    project: Project,
    board: Board,
    deps: string[],
  ): Promise<{ resolved: Located[]; unresolved: string[] }> {
    if (deps.some((d) => !this.index.get(project.slug)?.has(d))) await this.listAll(project, board);
    const index = this.projectIndex(project);
    const resolved: Located[] = [];
    const unresolved: string[] = [];
    for (const d of deps) {
      const at = index.get(d);
      if (at) resolved.push(at);
      else unresolved.push(d);
    }
    return { resolved, unresolved };
  }

  /** Make the issue's "blocked by" match the card's dependencies; blockers that are not cards are left alone. */
  private async setDeps(project: Project, issue: Located, wanted: Located[]): Promise<void> {
    const current = await this.gh.blockedBy(issue.repo, issue.number);
    const cardIds = new Set([...this.projectIndex(project).values()].map((l) => l.databaseId));
    const want = new Set(wanted.map((w) => w.databaseId));
    for (const id of want)
      if (!current.includes(id))
        await this.gh.addBlockedBy(issue.repo, issue.number, id).catch((e: unknown) => {
          // GitHub can hold a link its "blocked by" list leaves out; adding it again is refused, and it is there.
          if (!alreadyLinked(e)) throw e;
        });
    for (const id of current)
      if (!want.has(id) && cardIds.has(id)) await this.gh.removeBlockedBy(issue.repo, issue.number, id);
  }

  private async milestone(repo: string, title: string): Promise<number> {
    let known = this.milestoneNumbers.get(repo);
    if (!known?.has(title)) {
      known = new Map((await this.gh.milestones(repo)).map((m) => [m.title, m.number]));
      this.milestoneNumbers.set(repo, known);
    }
    const existing = known.get(title);
    if (existing !== undefined) return existing;
    const created = await this.gh.createMilestone(repo, title);
    known.set(title, created);
    return created;
  }

  private async issueTypes(owner: string): Promise<string[]> {
    const known = this.types.get(owner);
    if (known) return known;
    const types = await this.gh.issueTypes(owner);
    this.types.set(owner, types);
    return types;
  }

  // ---------- board ----------

  /** The project's board with every field and option boros needs, created on first use. */
  private async board(project: Project): Promise<Board> {
    const cached = this.boards.get(project.slug);
    if (cached) return cached;
    const first = project.repos[0];
    if (!first) throw new Error(`project ${project.slug} has no repository`);
    const owner = ownerOf(first.github);
    const title = boardTitle(project);
    let board = (await this.gh.findBoard(owner, title)) ?? (await this.gh.createBoard(owner, title));
    for (const key of Object.keys(BOARD_FIELDS) as BoardFieldKey[]) {
      const spec = BOARD_FIELDS[key];
      const field = board.fields.find((f) => f.name === spec.name);
      const missing = spec.options.filter((o) => !field?.options.some((x) => x.name === o));
      if (missing.length === 0) continue;
      const updated = field
        ? await this.gh.setFieldOptions(board.id, field, [...field.options.map((o) => o.name), ...missing])
        : await this.gh.createField(board.id, spec.name, [...spec.options]);
      board = { ...board, fields: [...board.fields.filter((f) => f.name !== spec.name), updated] };
    }
    this.boards.set(project.slug, board);
    return board;
  }

  private async setBoard(board: Board, issueNodeId: string, values: BoardValues): Promise<void> {
    const item = await this.gh.addToBoard(board.id, issueNodeId);
    for (const key of Object.keys(values) as BoardFieldKey[]) {
      const field = board.fields.find((f) => f.name === BOARD_FIELDS[key].name);
      if (!field) throw new Error(`board ${board.title} has no field ${BOARD_FIELDS[key].name}`);
      const value = values[key];
      if (value === null) {
        await this.gh.clearFieldValue(board.id, item, field.id);
        continue;
      }
      const option = field.options.find((o) => o.name === value);
      if (!option) throw new Error(`field ${field.name} of board ${board.title} has no option ${value}`);
      await this.gh.setFieldValue(board.id, item, field.id, option.id);
    }
  }

  // ---------- migration ----------

  /**
   * Move a project off boros labels, once: every card's status, priority and lane to the board, its version to a
   * milestone, its dependencies to native ones and done/cancelled to closing reasons; then delete the labels. A run
   * that fails halfway is completed by the next one, since the labels are deleted last.
   */
  private async migrate(project: Project, board: Board): Promise<void> {
    if (this.migrated.has(project.slug)) return;
    const labels = new Map<string, string[]>();
    for (const r of project.repos) {
      const own = (await this.gh.listLabels(r.github)).filter(isBorosLabel);
      if (own.length > 0) labels.set(r.github, own);
    }
    if (labels.size === 0) {
      this.migrated.add(project.slug);
      return;
    }
    const all = await this.listAll(project, board);
    let moved = 0;
    for (const { repo, issue } of all) {
      const card = issueToCard({ ...rest(issue), state_reason: issue.stateReason, labels: issue.labels });
      if (!card || card.project !== project.slug) continue;
      const located: Located = {
        repo,
        number: issue.number,
        databaseId: issue.databaseId,
        nodeId: issue.nodeId,
      };
      const { resolved, unresolved } = await this.resolveDeps(project, board, card.dependsOn);
      const state = issueStateFor(card.status);
      await this.gh.updateIssue(repo, issue.number, {
        body: cardToIssue(card, { kind: "native", unresolvedDeps: unresolved }).body,
        milestone: await this.milestone(repo, card.version),
        labels: issue.labels.filter((l) => !isBorosLabel(l)),
        ...(state.state === "closed" ? state : {}),
      });
      await this.setBoard(board, issue.nodeId, boardValuesFor(card));
      await this.setDeps(project, located, resolved);
      moved++;
    }
    let deleted = 0;
    for (const [repo, names] of labels)
      for (const name of names) {
        await this.gh.deleteLabel(repo, name);
        deleted++;
      }
    this.migrated.add(project.slug);
    this.hooks.migrated?.(
      project.slug,
      `Moved ${moved} card${moved === 1 ? "" : "s"} to the GitHub board "${board.title}", milestones and issue dependencies; deleted ${deleted} boros label${deleted === 1 ? "" : "s"}.`,
    );
  }
}

/** GitHub's answer to adding a "blocked by" link that already exists. */
function alreadyLinked(e: unknown): boolean {
  const status = typeof e === "object" && e !== null && "status" in e ? e.status : undefined;
  return status === 422 && e instanceof Error && /already been taken/i.test(e.message);
}

function rest(i: RawIssue): { number: number; html_url: string; title: string; body: string; state: string } {
  return { number: i.number, html_url: i.url, title: i.title, body: i.body, state: i.state };
}
