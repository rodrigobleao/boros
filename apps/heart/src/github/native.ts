import { createHash } from "node:crypto";
import { type Card, type CardStatus, issueCardId, normalizeCardPriority, type Project } from "@boros/shared";
import { GitHubUnavailableError, isNetworkError } from "../connectivity/connectivity";
import { Db } from "../db/database";
import { memoSpecs } from "../specs/source";
import {
  BOARD_FIELDS,
  type BoardFieldKey,
  type BoardValues,
  boardValuesFor,
  cardIdOfTitle,
  cardToIssue,
  closedBoardDrift,
  isBorosLabel,
  isIssueBlock,
  issueProblems,
  issueStateFor,
  issueToCard,
  issueTypeFor,
  labelsFor,
  type ReadOptions,
  readIds,
  specOfBody,
  storedId,
  storedIdOfIssue,
} from "./cards";
import { alreadyLinked, type ListedCard, migrateCards, retryAt } from "./migration";
import { MigrationStore } from "./migration-store";
import type { Board, BoardItem, GitHubIssues, Milestone, RawIssue } from "./port";

/** The longest one card write may take before it is abandoned (a hung request must not hold the card's lock). */
const WRITE_TIMEOUT_MS = 60_000;

/** An open issue that holds a card but is not one. */
export interface InvalidIssue {
  /** `owner/name` of the issue's repository. */
  repo: string;
  number: number;
  title: string;
  problems: string[];
}

/** What the store tells the heart. */
export interface CardStoreHooks {
  /** A problem the user must fix (a heart.problem notification). */
  problem?: (title: string, body: string) => void;
  /**
   * An open issue holds a boros-card block or a spec line and does not become a card: `problems` names each failing
   * field and its allowed values. Called on every listing that reads the issue; the receiver says it once.
   */
  invalid?: (issue: InvalidIssue) => void;
  /** A project's boros labels were moved to native fields: one digest entry. */
  migrated?: (project: string, summary: string) => void;
  /** A line for the heart's log (what reading GitHub cost); stderr when absent, so a command's output stays clean. */
  log?: (line: string) => void;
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

/**
 * Of two issues that carry one card id, whether `a` is the one that keeps it (FIX-241): an open issue over a closed
 * one, then the first repository of the project, then the lowest number. The listing and the card index both use it.
 */
function keepsIssue(
  project: Project,
  a: { repo: string; issue: RawIssue },
  b: { repo: string; issue: RawIssue },
): boolean {
  if ((a.issue.state === "open") !== (b.issue.state === "open")) return a.issue.state === "open";
  const order = (repo: string): number => project.repos.findIndex((r) => r.github === repo);
  if (a.repo !== b.repo) return order(a.repo) < order(b.repo);
  return a.issue.number < b.issue.number;
}

/** A card's issue, as dependencies and the board need it. */
interface Located {
  repo: string;
  number: number;
  databaseId: number;
  nodeId: string;
}

/** A project's issues and board items as last read: a listing reads only what changed since. */
interface Snapshot {
  /** Issue node id → issue. */
  issues: Map<string, { repo: string; issue: RawIssue }>;
  items: Map<string, BoardItem>;
}

/**
 * How far before the newest issue seen a listing asks again: an edit made while GitHub was paging an earlier listing
 * can be older than the newest issue that listing returned.
 */
const SINCE_MARGIN_MS = 2 * 60 * 1000;

/** Locks the listings of one project against each other, as a card id locks its writes (no card has this id). */
const LISTING = "#listing";

const points = (n: number) => `${n} GraphQL point${n === 1 ? "" : "s"}`;

/** While the scope is missing, look again at most this often (the user may refresh the token meanwhile). */
const SCOPE_RECHECK_MS = 10 * 60 * 1000;

/** How GraphQL words a failure on GitHub's side, which it answers with HTTP 200. */
const GRAPHQL_SERVER_ERROR = /something went wrong while executing your query/i;

/**
 * Whether GitHub failed a request on its side (FIX-171). A lost connection is not one, although Octokit gives it
 * status 500.
 */
function isServerError(e: unknown): boolean {
  if (!(e instanceof Error) || isNetworkError(e)) return false;
  const status = "status" in e ? e.status : undefined;
  return (typeof status === "number" && status >= 500) || GRAPHQL_SERVER_ERROR.test(e.message);
}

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
  /**
   * Of every project listed so far: `owner/repo#number` → the id its card is read under. A blocker issue in another
   * project resolves through it, so a renamed or prefixless blocker keeps its place in dependsOn.
   */
  private readonly listedIds = new Map<string, string>();
  private readonly milestoneCache = new Map<string, Map<string, Milestone>>();
  private readonly types = new Map<string, string[]>();
  private readonly snapshots = new Map<string, Snapshot>();
  /** Projects whose next listing must read every issue. */
  private readonly relist = new Set<string>();

  constructor(
    private readonly gh: GitHubIssues,
    private readonly hooks: CardStoreHooks = {},
    private readonly now: () => number = () => Date.now(),
    /** Where migration progress is kept; the default forgets it with the process. */
    private readonly store: MigrationStore = new MigrationStore(new Db(":memory:")),
    /**
     * How cards are read. With `issueIds` (off until the heart reads every card by its issue reference, HEART-140), a
     * card is listed under `<repo>#<number>` with its old `AREA-N` id as alias; either id finds its issue.
     */
    private readonly options: ReadOptions = {},
    /** How long one card write may take before it is abandoned and the card's lock freed. */
    private readonly writeTimeoutMs: number = WRITE_TIMEOUT_MS,
  ) {}

  /**
   * The project's cards. The first listing reads every issue; later ones read only the issues and board items that
   * changed, and every issue again when one is gone or after `changes` was asked without ETags.
   */
  async listCards(project: Project): Promise<Card[]> {
    const { value, points: spent } = await this.gh.metered(() => this.readCards(project));
    this.log(`GitHub card listing of ${project.slug}: ${points(spent)} (${value.read})`);
    return value.cards;
  }

  private async readCards(project: Project): Promise<{ cards: Card[]; read: string }> {
    if (!(await this.hasScope())) {
      // Halfway through a migration the labels are still there, and stale: only the board is right.
      if (this.halfMoved(project)) throw new ProjectScopeMissingError(project.slug);
      return { cards: await this.readLabels(project), read: "every issue, on labels" };
    }
    const board = await this.board(project);
    await this.startMigration(project, board);
    return this.locked(project, [LISTING], async () => {
      const snapshot = this.snapshots.get(project.slug);
      if (snapshot && !this.relist.has(project.slug) && this.migrated.has(project.slug)) {
        const changed = await this.readChanged(project, board, snapshot);
        if (changed)
          return {
            cards: await this.listed(project, board, changed.all),
            read: `${changed.read} changed issues`,
          };
      }
      return {
        cards: await this.listed(project, board, await this.readEvery(project, board)),
        read: "every issue",
      };
    });
  }

  private async readEvery(project: Project, board: Board): Promise<Array<{ repo: string; issue: RawIssue }>> {
    const migrated = this.migrated.has(project.slug);
    // The items first: a card moved while the issues are listed shows as changed at the next listing.
    const items = migrated ? await this.gh.boardItems(board) : [];
    const all = await this.listAll(project, board);
    if (migrated) {
      this.snapshots.set(project.slug, {
        issues: new Map(all.map((a) => [a.issue.nodeId, a])),
        items: new Map(items.map((i) => [i.id, i])),
      });
      this.relist.delete(project.slug);
    }
    return all;
  }

  /**
   * The snapshot brought up to date, and how many issues were read for it; null when an issue left a repository
   * (deleted or transferred), which only a full listing tells.
   */
  private async readChanged(
    project: Project,
    board: Board,
    before: Snapshot,
  ): Promise<{ all: Array<{ repo: string; issue: RawIssue }>; read: number } | null> {
    const items = new Map((await this.gh.boardItems(board)).map((i) => [i.id, i]));
    const issues = new Map(before.issues);
    const read = new Map<string, { repo: string; issue: RawIssue }>();
    for (const r of project.repos) {
      const newest = [...before.issues.values()].reduce(
        (max, i) => (i.repo === r.github ? Math.max(max, Date.parse(i.issue.updatedAt)) : max),
        0,
      );
      const since = newest > 0 ? new Date(newest - SINCE_MARGIN_MS).toISOString() : null;
      const changed = await this.gh.changedIssues(r.github, since, board.id);
      for (const issue of changed.issues) {
        read.set(issue.nodeId, { repo: r.github, issue });
        issues.set(issue.nodeId, { repo: r.github, issue });
      }
      if ([...issues.values()].filter((i) => i.repo === r.github).length !== changed.total) return null;
    }
    // Items that changed, appeared or left the board: their issue is read again.
    const moved = [
      ...[...items.values()].filter((i) => before.items.get(i.id)?.updatedAt !== i.updatedAt),
      ...[...before.items.values()].filter((i) => !items.has(i.id)),
    ].flatMap((i) => (i.issue && !read.has(i.issue) ? [i.issue] : []));
    if (moved.length > 0)
      for (const { repo, issue } of await this.gh.issuesByNodeId(moved, board.id)) {
        // The board may hold issues of other repositories; GitHub's spelling of a name may differ in case.
        const own = project.repos.find((r) => r.github.toLowerCase() === repo.toLowerCase());
        if (!own) continue;
        read.set(issue.nodeId, { repo: own.github, issue });
        issues.set(issue.nodeId, { repo: own.github, issue });
      }
    this.snapshots.set(project.slug, { issues, items });
    const index = this.projectIndex(project);
    for (const [id, at] of this.located(project, [...read.values()])) index.set(id, at);
    const order = project.repos.map((r) => r.github);
    const all = [...issues.values()].sort(
      (a, b) => order.indexOf(a.repo) - order.indexOf(b.repo) || a.issue.number - b.issue.number,
    );
    return { all, read: read.size };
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
   * Whether the project's cards changed since `etags`, for one small GraphQL query: a conditional request per
   * repository (an unchanged one costs no rate limit), the issue counts, and the board's items. No ETags: the
   * caller wants every issue read again at the next listing.
   */
  async changes(project: Project, etags: Record<string, string>): Promise<CardChanges> {
    if (Object.keys(etags).length === 0) this.relist.add(project.slug);
    const { value, points: spent } = await this.gh.metered(() => this.check(project, etags));
    this.log(
      `GitHub card check of ${project.slug}: ${points(spent)} (${value.changed ? "changed" : "unchanged"})`,
    );
    return value;
  }

  private async check(project: Project, etags: Record<string, string>): Promise<CardChanges> {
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
    const counts = await this.gh.issueCounts(project.repos.map((r) => r.github));
    const items = board ? await this.gh.boardItems(board) : [];
    const fingerprint = createHash("sha1")
      .update(JSON.stringify([counts, items.map((i) => [i.id, i.updatedAt]).sort()]))
      .digest("hex");
    if (etags[FINGERPRINT] !== fingerprint) changed = true;
    next[FINGERPRINT] = fingerprint;
    return { changed, etags: next, pollSeconds };
  }

  private log(line: string): void {
    (this.hooks.log ?? console.error)(line);
  }

  async createCard(project: Project, card: Card): Promise<Card> {
    const repo = repoOf(project, card);
    if (!(await this.hasScope())) {
      this.refuseMigrated(project);
      const issue = cardToIssue(card);
      for (const l of issue.labels) await this.gh.ensureLabel(repo, l);
      const created = await this.gh.createIssue(repo, { ...issue, milestone: null, type: null });
      return newIssueCard(card, this.createdIds(card, created.number), created);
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
    const ids = this.createdIds(card, created.number);
    const index = this.projectIndex(project);
    // A provisional id (issueIdentity) names nothing once the issue exists: only the card's ids find it.
    if (!card.issueIdentity) index.set(card.id, located);
    index.set(ids.id, located);
    await this.setBoard(board, located.nodeId, boardValuesFor(card));
    await this.setDeps(project, located, resolved);
    const state = issueStateFor(card.status);
    if (state.state === "closed") await this.gh.updateIssue(repo, created.number, state);
    return newIssueCard(card, ids, created);
  }

  /**
   * A new card's ids: a spec-backed card is its issue from the start (it has no block to hold another id), and so is
   * one created with `issueIdentity` (boros#850).
   */
  private createdIds(card: Card, number: number): { id: string; alias?: string } {
    if (card.spec || card.issueIdentity) return { id: issueCardId(card.repo, number) };
    return readIds(storedId(card), card.repo, number, this.options);
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    await this.writing(project, storedId(card), () => this.writeCard(project, card));
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    await this.writing(project, storedId(card), () => this.writeStatus(project, card, status));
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
    const cards: Array<{ card: Card; repo: string; issue: RawIssue }> = [];
    const all: Array<{ repo: string; issue: RawIssue }> = [];
    for (const r of project.repos) {
      const issues = await this.gh.listIssues(r.github, null);
      // An open card without a status label lives on a board this token cannot read.
      if (
        issues.some(
          (i) => i.state === "open" && isCardBody(i.body) && !i.labels.some((l) => l.startsWith("status:")),
        )
      ) {
        this.migrated.add(project.slug);
        throw new ProjectScopeMissingError(project.slug);
      }
      all.push(...issues.map((issue) => ({ repo: r.github, issue })));
    }
    const phases = specPhases(project, all);
    const specs = this.options.specs ? memoSpecs(this.options.specs) : undefined;
    for (const { repo, issue: i } of all) {
      const input = {
        ...rest(i),
        ...context(project, repo, i, phases),
        state_reason: i.stateReason,
        labels: i.labels,
      };
      const card = issueToCard(input, { ...this.options, specs });
      if (!card) this.reportInvalid(repo, i, issueProblems(input, { ...this.options, specs }));
      if (card && card.project === project.slug) cards.push({ card, repo, issue: i });
    }
    return withAliasedDeps(this.withoutDuplicateIds(project, cards));
  }

  private reportInvalid(repo: string, issue: RawIssue, problems: string[] | null): void {
    if (problems) this.hooks.invalid?.({ repo, number: issue.number, title: issue.title, problems });
  }

  /**
   * Two open issues that carry one card id (FIX-241): the one with the lowest number in the first repository keeps the
   * id, and the others are reported through the invalid hook (one comment and one heart.problem, said once) and are
   * not listed.
   */
  private withoutDuplicateIds(
    project: Project,
    entries: Array<{ card: Card; repo: string; issue: RawIssue }>,
  ): Card[] {
    const keeper = new Map<string, { repo: string; issue: RawIssue }>();
    for (const e of entries) {
      if (e.issue.state !== "open") continue;
      const first = keeper.get(e.card.id);
      if (!first || keepsIssue(project, { repo: e.repo, issue: e.issue }, first))
        keeper.set(e.card.id, { repo: e.repo, issue: e.issue });
    }
    const cards: Card[] = [];
    for (const e of entries) {
      const kept = keeper.get(e.card.id);
      if (
        e.issue.state === "open" &&
        kept &&
        (kept.repo !== e.repo || kept.issue.number !== e.issue.number)
      ) {
        this.reportInvalid(e.repo, e.issue, [
          `card id ${e.card.id} is also carried by open issue ${kept.repo}#${kept.issue.number}, which boros keeps; give this issue another id or close it`,
        ]);
        continue;
      }
      cards.push(e.card);
    }
    return cards;
  }

  /** The listed issues as cards, with the board status of closed ones reconciled (reconcileClosed). */
  private async listed(
    project: Project,
    board: Board,
    all: Array<{ repo: string; issue: RawIssue }>,
  ): Promise<Card[]> {
    const drifts: Array<{ card: Card; nodeId: string }> = [];
    const cards = this.toCards(project, all, (card, issue) => drifts.push({ card, nodeId: issue.nodeId }));
    await this.reconcileClosed(project, board, drifts);
    return cards;
  }

  /**
   * Closed issues whose board status says otherwise get the status of their closing reason on the board (FIX-131,
   * ADR 0037). The listing never fails for it: a card that could not be corrected is logged and tried again at the
   * next listing, and its card already reads as closed.
   */
  private async reconcileClosed(
    project: Project,
    board: Board,
    drifts: Array<{ card: Card; nodeId: string }>,
  ): Promise<void> {
    for (const { card, nodeId } of drifts)
      await this.writing(project, storedId(card), () =>
        this.setBoard(board, nodeId, boardValuesFor(card)),
      ).catch((e: unknown) =>
        console.error(
          `the board status of closed card ${card.id} (${project.slug}) could not be set to ${card.status}: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /**
   * `drift` hears of each closed card whose board status holds another value. `options` default to the store's: the
   * migration reads by the ids stored in the issues, whatever the listing reads by.
   */
  private toCards(
    project: Project,
    all: Array<{ repo: string; issue: RawIssue }>,
    drift?: (card: Card, issue: RawIssue) => void,
    options: ReadOptions = this.options,
  ): Card[] {
    const byIssue = new Map<string, string>();
    for (const [key, ids] of this.cardIds(project, all, options)) {
      byIssue.set(key, ids.id);
      this.listedIds.set(key, ids.id);
    }
    const fieldKeys = new Map<string, BoardFieldKey>(
      (Object.keys(BOARD_FIELDS) as BoardFieldKey[]).map((k) => [BOARD_FIELDS[k].name, k]),
    );
    const phases = specPhases(project, all);
    const read: ReadOptions = { ...options, ...(options.specs ? { specs: memoSpecs(options.specs) } : {}) };
    const cards: Array<{ card: Card; repo: string; issue: RawIssue }> = [];
    for (const { repo, issue } of all) {
      const values: Partial<Record<BoardFieldKey, string>> = {};
      for (const [name, value] of Object.entries(issue.boardItem?.values ?? {})) {
        const key = fieldKeys.get(name);
        if (key) values[key] = value;
      }
      // A blocker in another project: by the id it was read under there, else by its title's old id. One in a project
      // not listed yet resolves at the next listing that reads this issue.
      const blockedBy = issue.blockedBy.flatMap((b) => {
        const key = `${b.repo}#${b.number}`;
        const id = byIssue.get(key) ?? this.listedIds.get(key) ?? cardIdOfTitle(b.title);
        return id ? [id] : [];
      });
      const input = {
        ...rest(issue),
        ...context(project, repo, issue, phases),
        state_reason: issue.stateReason,
        labels: issue.labels,
        milestone: issue.milestone,
        board: values,
        blockedBy,
      };
      const card = issueToCard(input, read);
      if (!card) this.reportInvalid(repo, issue, issueProblems(input, read));
      if (!card || card.project !== project.slug) continue;
      cards.push({ card, repo, issue });
      if (closedBoardDrift(card, values)) drift?.(card, issue);
    }
    return withAliasedDeps(this.withoutDuplicateIds(project, cards));
  }

  /**
   * The ids of the issues that are cards, by `owner/repo#number`: the id stored in the issue and, with `issueIds`,
   * the issue reference it is read under.
   */
  private cardIds(
    project: Project,
    all: Array<{ repo: string; issue: RawIssue }>,
    options: ReadOptions,
  ): Map<string, { id: string; alias?: string }> {
    const ids = new Map<string, { id: string; alias?: string }>();
    for (const { repo, issue } of all) {
      const stored = storedIdOfIssue(issue.title, issue.body);
      const name = repoName(project, repo);
      if (!name) continue;
      if (stored && issue.body.includes(FENCE))
        ids.set(`${repo}#${issue.number}`, readIds(stored, name, issue.number, options));
      else if (issue.body.includes(FENCE) && isIssueBlock(issue.body))
        ids.set(`${repo}#${issue.number}`, { id: issueCardId(name, issue.number) });
      else if (!issue.body.includes(FENCE) && specOfBody(issue.body))
        ids.set(`${repo}#${issue.number}`, { id: issueCardId(name, issue.number) });
    }
    return ids;
  }

  /** Every issue of the project's repositories, refreshing the card index on the way. */
  private async listAll(project: Project, board: Board): Promise<Array<{ repo: string; issue: RawIssue }>> {
    const all: Array<{ repo: string; issue: RawIssue }> = [];
    for (const r of project.repos)
      for (const issue of await this.gh.listIssues(r.github, board.id)) all.push({ repo: r.github, issue });
    this.index.set(project.slug, this.located(project, all));
    return all;
  }

  /** Card id → its issue, of the issues that are cards: by the id stored in the issue and the one it is read under. */
  private located(project: Project, all: Array<{ repo: string; issue: RawIssue }>): Map<string, Located> {
    const byKey = new Map(all.map((a) => [`${a.repo}#${a.issue.number}`, a]));
    const index = new Map<string, Located>();
    for (const [key, ids] of this.cardIds(project, all, this.options)) {
      const at = byKey.get(key);
      if (!at) continue;
      const located = {
        repo: at.repo,
        number: at.issue.number,
        databaseId: at.issue.databaseId,
        nodeId: at.issue.nodeId,
      };
      // Two issues with one id (FIX-241): the issue withoutDuplicateIds keeps is the card writes reach.
      const held = index.get(ids.id);
      if (held) {
        const heldIssue = byKey.get(`${held.repo}#${held.number}`);
        if (heldIssue && !keepsIssue(project, at, heldIssue)) continue;
      }
      index.set(ids.id, located);
      if (ids.alias) index.set(ids.alias, located);
    }
    return index;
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
    for (const card of this.toCards(project, all, undefined, { specs: this.options.specs })) {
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

  /**
   * Wait for a write, but not forever: a request that never answers must not keep the card's lock. The late write is
   * left to finish (or fail) on its own; the caller gets a retryable error, so the outbox sends the write again.
   */
  private async withDeadline(write: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new GitHubUnavailableError(new Error(`write timed out after ${this.writeTimeoutMs} ms`))),
        this.writeTimeoutMs,
      );
    });
    write.catch(() => {});
    try {
      await Promise.race([write, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A write of one card: never at the same time as a migration batch that holds it. */
  private writing(project: Project, id: string, write: () => Promise<void>): Promise<void> {
    return this.locked(project, [id], async () => {
      try {
        await this.withDeadline(write());
      } catch (e) {
        throw isServerError(e) ? new GitHubUnavailableError(e) : e;
      } finally {
        this.written(project).add(id);
      }
    });
  }
}

/** The card a new issue holds: under its ids, with its issue, without the create-only `issueIdentity`. */
function newIssueCard(
  card: Card,
  ids: { id: string; alias?: string },
  issue: { number: number; url: string },
): Card {
  const { issueIdentity: _, ...rest } = card;
  return normalizeCardPriority({ ...rest, ...ids, issue: { number: issue.number, url: issue.url } });
}

/** Dependencies named by an old id (in the issue block) point to the card that id is now the alias of. */
function withAliasedDeps(cards: Card[]): Card[] {
  const byAlias = new Map(cards.flatMap((c) => (c.alias ? [[c.alias, c.id] as const] : [])));
  if (byAlias.size === 0) return cards;
  return cards.map((c) => {
    if (!c.dependsOn.some((d) => byAlias.has(d))) return c;
    return { ...c, dependsOn: [...new Set(c.dependsOn.map((d) => byAlias.get(d) ?? d))] };
  });
}

/** Whether an issue body holds a card: a legacy block or a spec-backed card's spec line (ADR 0036). */
function isCardBody(body: string): boolean {
  return body.includes(FENCE) || specOfBody(body) !== null;
}

/** The repository's name in the project; GitHub's spelling of `owner/name` may differ in case. */
function repoName(project: Project, github: string): string | undefined {
  return project.repos.find((r) => r.github.toLowerCase() === github.toLowerCase())?.name;
}

/**
 * The card ids of spec-backed issues by spec and phase (`<repo name>\n<spec dir>` → phase → id): an open issue wins
 * over a closed one for the same phase, then the oldest.
 */
function specPhases(
  project: Project,
  all: Array<{ repo: string; issue: RawIssue }>,
): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const chosen = new Map<string, RawIssue>();
  for (const { repo, issue } of all) {
    const name = repoName(project, repo);
    const spec = issue.body.includes(FENCE) ? null : specOfBody(issue.body);
    if (!name || !spec) continue;
    const key = `${name}\n${spec.dir}`;
    const at = `${key}\n${spec.phase}`;
    const before = chosen.get(at);
    const better =
      !before ||
      (before.state === "closed" && issue.state === "open") ||
      (before.state === issue.state && issue.number < before.number);
    if (!better) continue;
    chosen.set(at, issue);
    out.set(key, { ...out.get(key), [spec.phase]: issueCardId(name, issue.number) });
  }
  return out;
}

/** What a spec-backed issue cannot say itself: where it was listed, when it was opened and its spec's other phases. */
function context(
  project: Project,
  github: string,
  issue: RawIssue,
  phases: Map<string, Record<string, string>>,
): { where?: { project: string; repo: string }; created_at?: string; specPhases?: Record<string, string> } {
  const name = repoName(project, github);
  if (!name) return {};
  const spec = specOfBody(issue.body);
  return {
    where: { project: project.slug, repo: name },
    ...(issue.createdAt ? { created_at: issue.createdAt } : {}),
    ...(spec ? { specPhases: phases.get(`${name}\n${spec.dir}`) ?? {} } : {}),
  };
}

function rest(i: RawIssue): { number: number; html_url: string; title: string; body: string; state: string } {
  return { number: i.number, html_url: i.url, title: i.title, body: i.body, state: i.state };
}
