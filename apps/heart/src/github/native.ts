import { type Card, type CardStatus, issueCardId, type Project } from "@boros/shared";
import { Db } from "../db/database";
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
  legacyIdOf,
  legacyIdOfBody,
} from "./cards";
import { alreadyLinked, type ListedCard, migrateCards, retryAt } from "./migration";
import { MigrationStore } from "./migration-store";
import type { Board, GitHubIssues, Milestone, RawIssue } from "./port";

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
 * dependencies and done/cancelled are closing reasons; listing the cards of a project still on boros labels starts
 * its migration in the background (FIX-48). Without the scope, projects not migrated yet keep working on labels.
 */
export class GitHubCards {
  private scope: { ok: boolean; at: number } | null = null;
  private warned = false;
  /** Projects whose labels are known to be gone. */
  private readonly migrated = new Set<string>();
  /** Projects whose cards are (at least partly) on a board: labels must not be written again. */
  private readonly onBoard = new Set<string>();
  /** The one migration run of each project, and the one check for whether it needs one. */
  private readonly runs = new Map<string, Promise<void>>();
  private readonly checks = new Map<string, Promise<void>>();
  /** Per `project/card`: the end of the last write queued for it. */
  private readonly locks = new Map<string, Promise<void>>();
  private readonly writtenCards = new Map<string, Set<string>>();
  private readonly boards = new Map<string, Board>();
  /** Per project: card id → its issue. */
  private readonly index = new Map<string, Map<string, Located>>();
  private readonly milestoneCache = new Map<string, Map<string, Milestone>>();
  private readonly types = new Map<string, string[]>();

  constructor(
    private readonly gh: GitHubIssues,
    private readonly hooks: CardStoreHooks = {},
    private readonly now: () => number = () => Date.now(),
    /** Where migration progress is kept; the default forgets it with the process. */
    private readonly store: MigrationStore = new MigrationStore(new Db(":memory:")),
  ) {}

  async listCards(project: Project): Promise<Card[]> {
    if (!(await this.hasScope())) {
      // Halfway through a migration the labels are still there, and stale: only the board is right.
      if (this.halfMoved(project)) throw new ProjectScopeMissingError(project.slug);
      return this.readLabels(project);
    }
    const board = await this.board(project);
    await this.startMigration(project, board);
    return this.readNative(project, board);
  }

  /** Start the project's migration again if it is unfinished, due and not running (after a restart or a failure). */
  async resumeMigration(project: Project): Promise<void> {
    if (!(await this.hasScope())) return;
    try {
      await this.startMigration(project, await this.board(project));
    } catch (e) {
      // GitHub did not answer: back off instead of asking again on every tick.
      this.retryLater(project.slug);
      throw e;
    }
  }

  /** Resolves once no migration is running. */
  async migrationsSettled(): Promise<void> {
    await Promise.all([...this.runs.values()]);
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
      return {
        ...card,
        id: issueCardId(card.repo, created.number),
        alias: legacyIdOf(card),
        issue: { number: created.number, url: created.url },
      };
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
      milestone: (await this.milestone(repo, card.version)).number,
      type: types.includes(type) ? type : null,
    });
    const located: Located = {
      repo,
      number: created.number,
      databaseId: created.databaseId,
      nodeId: created.nodeId,
    };
    const id = issueCardId(card.repo, created.number);
    this.projectIndex(project).set(id, located);
    await this.setBoard(board, located.nodeId, boardValuesFor(card));
    await this.setDeps(project, located, resolved);
    const state = issueStateFor(card.status);
    if (state.state === "closed") await this.gh.updateIssue(repo, created.number, state);
    return { ...card, id, alias: legacyIdOf(card), issue: { number: created.number, url: created.url } };
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    await this.writing(project, card.id, () => this.writeCard(project, card));
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    await this.writing(project, card.id, () => this.writeStatus(project, card, status));
  }

  private async writeCard(project: Project, card: Card): Promise<void> {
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
      milestone: (await this.milestone(repo, card.version)).number,
      ...issueStateFor(card.status),
    });
    await this.setBoard(board, located.nodeId, boardValuesFor(card));
    await this.setDeps(project, located, resolved);
  }

  private async writeStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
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
    if (this.migrated.has(project.slug) || this.onBoard.has(project.slug) || this.halfMoved(project))
      throw new ProjectScopeMissingError(project.slug);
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
        const card = issueToCard({ ...rest(i), repo: r.name, state_reason: i.stateReason, labels: i.labels });
        if (card && card.project === project.slug) cards.push(card);
      }
    }
    // Dependencies written by old id name the card they are an alias of.
    const aliases = new Map(cards.flatMap((c) => (c.alias ? [[c.alias, c.id] as const] : [])));
    return cards.map((c) => ({ ...c, dependsOn: [...new Set(c.dependsOn.map((d) => aliases.get(d) ?? d))] }));
  }

  private async readNative(project: Project, board: Board): Promise<Card[]> {
    return this.toCards(project, await this.listAll(project, board));
  }

  private toCards(project: Project, all: Array<{ repo: string; issue: RawIssue }>): Card[] {
    // `owner/name#n` → the card's id; an old id → the card it is an alias of.
    const byIssue = new Map<string, string>();
    const aliases = new Map<string, string>();
    for (const { repo, issue } of all) {
      const id = cardIdOf(project, repo, issue);
      if (!id) continue;
      byIssue.set(`${repo}#${issue.number}`, id);
      const alias = legacyIdOfBody(issue.body);
      if (alias) aliases.set(alias, id);
    }
    const fieldKeys = new Map<string, BoardFieldKey>(
      (Object.keys(BOARD_FIELDS) as BoardFieldKey[]).map((k) => [BOARD_FIELDS[k].name, k]),
    );
    const cards: Card[] = [];
    for (const { repo, issue } of all) {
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
        repo: repoName(project, repo),
        state_reason: issue.stateReason,
        labels: issue.labels,
        milestone: issue.milestone,
        board: values,
        blockedBy,
      });
      // Dependencies written by old id name the card they are an alias of.
      if (card && card.project === project.slug)
        cards.push({ ...card, dependsOn: [...new Set(card.dependsOn.map((d) => aliases.get(d) ?? d))] });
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
      const id = cardIdOf(project, repo, issue);
      if (!id) continue;
      const located = { repo, number: issue.number, databaseId: issue.databaseId, nodeId: issue.nodeId };
      index.set(id, located);
      // An old id still finds its card's issue (a dependency or a write queued before ADR 0035).
      const alias = legacyIdOfBody(issue.body);
      if (alias && !index.has(alias)) index.set(alias, located);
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
          const status = typeof e === "object" && e !== null && "status" in e ? e.status : undefined;
          if (status !== 422 || !(e instanceof Error) || !alreadyLinked(e.message)) throw e;
        });
    for (const id of current)
      if (!want.has(id) && cardIds.has(id)) await this.gh.removeBlockedBy(issue.repo, issue.number, id);
  }

  private async milestone(repo: string, title: string): Promise<Milestone> {
    let known = this.milestoneCache.get(repo);
    if (!known?.has(title)) {
      known = new Map((await this.gh.milestones(repo)).map((m) => [m.title, m]));
      this.milestoneCache.set(repo, known);
    }
    const existing = known.get(title);
    if (existing) return existing;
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

  private halfMoved(project: Project): boolean {
    return this.store.get(project.slug)?.finishedAt === null && this.store.cards(project.slug).length > 0;
  }

  private retryLater(slug: string): void {
    const rounds = this.store.get(slug)?.rounds ?? 0;
    this.store.pause(slug, retryAt(this.now(), rounds), new Date(this.now()).toISOString());
  }

  /**
   * Start moving a project off boros labels, in the background, if it still has some. Resolves once that is decided,
   * never once the cards are moved: listings during a migration read board values first and labels where a card has
   * none yet.
   */
  private async startMigration(project: Project, board: Board): Promise<void> {
    const slug = project.slug;
    if (this.migrated.has(slug) || this.runs.has(slug)) return;
    const record = this.store.get(slug);
    if (record && !record.finishedAt) {
      this.onBoard.add(slug);
      if (record.retryAt && Date.parse(record.retryAt) > this.now()) return;
    }
    let check = this.checks.get(slug);
    if (!check) {
      check = this.checkLabels(project, board).finally(() => this.checks.delete(slug));
      this.checks.set(slug, check);
    }
    await check;
  }

  private async borosLabels(project: Project): Promise<Map<string, string[]>> {
    const labels = new Map<string, string[]>();
    for (const r of project.repos) {
      const own = (await this.gh.listLabels(r.github)).filter(isBorosLabel);
      if (own.length > 0) labels.set(r.github, own);
    }
    return labels;
  }

  private async checkLabels(project: Project, board: Board): Promise<void> {
    const slug = project.slug;
    if ((await this.borosLabels(project)).size === 0) {
      // A run stopped after deleting the last label: only the report is left.
      if (this.store.get(slug)?.finishedAt === null) this.finishMigration(project, board);
      this.migrated.add(slug);
      return;
    }
    this.onBoard.add(slug);
    const run = this.runMigration(project, board)
      .catch((e: unknown) => {
        // Recording the failure failed too (the heart is closing): the next start runs the migration again.
        console.error(`card migration of ${slug} stopped: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => this.runs.delete(slug));
    this.runs.set(slug, run);
  }

  private async runMigration(project: Project, board: Board): Promise<void> {
    const slug = project.slug;
    const rounds = this.store.get(slug)?.rounds ?? 0;
    try {
      const { failed } = await migrateCards(
        {
          gh: this.gh,
          store: this.store,
          now: this.now,
          list: (p, b) => this.listCardsById(p, b),
          milestone: (repo, title) => this.milestone(repo, title),
          locked: (p, ids, fn) => this.locked(p, ids, fn),
          written: (p) => this.written(p),
        },
        project,
        board,
      );
      const [first] = failed;
      if (first) {
        this.retryLater(slug);
        if (rounds === 0)
          this.hooks.problem?.(
            `Card migration of ${slug}: ${failed.length} card${failed.length === 1 ? "" : "s"} failed`,
            `${first.card}: ${first.error}. The other cards moved; boros retries the rest by itself (see boros status ${slug}).`,
          );
        return;
      }
      for (const [repo, names] of await this.borosLabels(project))
        for (const name of names) await this.gh.deleteLabel(repo, name);
      this.finishMigration(project, board);
      this.migrated.add(slug);
    } catch (e) {
      this.retryLater(slug);
      if (rounds === 0)
        this.hooks.problem?.(
          `Card migration of ${slug} stopped`,
          `${e instanceof Error ? e.message : String(e)}. boros retries it by itself.`,
        );
    }
  }

  private finishMigration(project: Project, board: Board): void {
    const moved = this.store.cards(project.slug).filter((c) => c.state === "done").length;
    this.store.finish(project.slug, new Date(this.now()).toISOString());
    this.hooks.migrated?.(
      project.slug,
      `Moved ${moved} card${moved === 1 ? "" : "s"} to the GitHub board "${board.title}", milestones and issue dependencies; deleted the boros labels.`,
    );
  }

  private async listCardsById(project: Project, board: Board): Promise<Map<string, ListedCard>> {
    const all = await this.listAll(project, board);
    const issues = new Map(all.map((a) => [a.issue.url, a]));
    const out = new Map<string, ListedCard>();
    for (const card of this.toCards(project, all)) {
      const at = card.issue ? issues.get(card.issue.url) : undefined;
      if (at) out.set(card.id, { ...at, card });
    }
    return out;
  }

  private written(project: Project): Set<string> {
    let set = this.writtenCards.get(project.slug);
    if (!set) {
      set = new Set();
      this.writtenCards.set(project.slug, set);
    }
    return set;
  }

  /** Run `fn` after every earlier write of these cards, and before any later one. */
  private async locked<T>(project: Project, ids: string[], fn: () => Promise<T>): Promise<T> {
    const keys = ids.map((id) => `${project.slug}/${id}`);
    const before = keys.map((k) => this.locks.get(k));
    let release = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const k of keys) this.locks.set(k, mine);
    await Promise.all(before);
    try {
      return await fn();
    } finally {
      release();
      for (const k of keys) if (this.locks.get(k) === mine) this.locks.delete(k);
    }
  }

  /** A write of one card: never at the same time as a migration batch that holds it. */
  private writing(project: Project, id: string, write: () => Promise<void>): Promise<void> {
    return this.locked(project, [id], async () => {
      try {
        await write();
      } finally {
        this.written(project).add(id);
      }
    });
  }
}

/** The name of the project's repository `owner/name`. */
function repoName(project: Project, repo: string): string | undefined {
  return project.repos.find((r) => r.github === repo)?.name;
}

/** The id of the card an issue holds (ADR 0035: `<repo>#<number>`), or null when it holds none. */
function cardIdOf(project: Project, repo: string, issue: RawIssue): string | null {
  const name = repoName(project, repo);
  return name && issue.body.includes(FENCE) ? issueCardId(name, issue.number) : null;
}

function rest(i: RawIssue): { number: number; html_url: string; title: string; body: string; state: string } {
  return { number: i.number, html_url: i.url, title: i.title, body: i.body, state: i.state };
}
