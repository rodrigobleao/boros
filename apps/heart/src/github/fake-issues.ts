import { createHash } from "node:crypto";
import type {
  Board,
  BoardField,
  BoardItem,
  CardWrite,
  ChangedIssues,
  GitHubIssues,
  IssuesVersion,
  IssueWrite,
  Milestone,
  RawIssue,
} from "./port";

/** Names of a GitHub Projects board's built-in fields: GitHub refuses a custom field with one of them. */
const RESERVED_FIELD_NAMES = new Set([
  "title",
  "assignees",
  "status",
  "labels",
  "linked pull requests",
  "milestone",
  "repository",
  "reviewers",
  "parent issue",
  "sub-issues progress",
  "type",
  "tracks",
  "tracked by",
]);

interface FakeIssue {
  repo: string;
  nodeId: string;
  databaseId: number;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  stateReason: string | null;
  labels: string[];
  milestone: number | null;
  type: string | null;
  blockedBy: number[];
}

interface FakeBoard extends Board {
  owner: string;
  /** Item id → issue node id and its values by field id (option id). */
  items: Map<string, { issue: string; values: Map<string, string> }>;
}

/** GitHub in memory, at the boundary card storage uses (tests only: no network). */
export class FakeIssues implements GitHubIssues {
  /** Token scopes; null when the token does not list them. */
  tokenScopes: string[] | null = ["repo", "project"];
  /** Owners that are organizations, with their issue types. */
  orgTypes = new Map<string, string[]>();
  issues: FakeIssue[] = [];
  labels = new Map<string, Set<string>>();
  milestoneList = new Map<string, Milestone[]>();
  boards: FakeBoard[] = [];
  /** Every call that changes something, in order: `method repo-or-board …`. */
  writes: string[] = [];
  /** The `x-poll-interval` the issues endpoint sends, in seconds; null sends none. */
  pollInterval: number | null = null;
  /** Conditional requests on issues, in order: `repo etag-sent`. */
  versionCalls: string[] = [];
  /**
   * Every GraphQL query that reads, in order, with the points GitHub charges for it: a page of 50 issues with their
   * board values 4, a page of 10 changed issues 1, 50 issues by node id 4, anything else 1. REST costs none.
   */
  queries: Array<{ name: string; points: number }> = [];
  /** Whether board items are read through REST; false: through GraphQL, a query per 100. */
  restItems = true;
  private seq = 0;
  private clock = Date.parse("2026-01-01T00:00:00Z");
  private readonly stamps = new Map<string, { content: string; at: string }>();

  private charge(name: string, points: number): void {
    this.queries.push({ name, points });
  }

  /** When `key` last changed: GitHub's `updatedAt`, which moves only when the content does. */
  private updatedAt(key: string, content: unknown): string {
    const now = JSON.stringify(content);
    const known = this.stamps.get(key);
    if (known?.content === now) return known.at;
    this.clock += 10 * 60 * 1000;
    const at = new Date(this.clock).toISOString();
    this.stamps.set(key, { content: now, at });
    return at;
  }

  async metered<T>(run: () => Promise<T>): Promise<{ value: T; points: number }> {
    const from = this.queries.length;
    const value = await run();
    return { value, points: this.queries.slice(from).reduce((sum, q) => sum + q.points, 0) };
  }

  private next(): number {
    this.seq += 1;
    return this.seq;
  }

  /** An issue as boros left it before native fields, labels and all. */
  seedIssue(
    repo: string,
    input: { title: string; body: string; labels: string[]; state?: "open" | "closed" },
  ): void {
    const n = this.issues.filter((i) => i.repo === repo).length + 1;
    const id = this.next();
    const repoLabels = this.labels.get(repo) ?? new Set();
    for (const l of input.labels) repoLabels.add(l);
    this.labels.set(repo, repoLabels);
    this.issues.push({
      repo,
      nodeId: `I_${id}`,
      databaseId: 1000 + id,
      number: n,
      title: input.title,
      body: input.body,
      state: input.state ?? "open",
      stateReason: input.state === "closed" ? "completed" : null,
      labels: [...input.labels],
      milestone: null,
      type: null,
      blockedBy: [],
    });
  }

  issue(repo: string, number: number): FakeIssue {
    const found = this.issues.find((i) => i.repo === repo && i.number === number);
    if (!found) throw new Error(`no issue ${repo}#${number}`);
    return found;
  }

  milestoneTitle(repo: string, number: number | null): string | null {
    return this.milestoneList.get(repo)?.find((m) => m.number === number)?.title ?? null;
  }

  /** The values of an issue on a board, by field name and option name. */
  boardValues(boardId: string, nodeId: string): Record<string, string> {
    const board = this.boards.find((b) => b.id === boardId);
    const item = [...(board?.items.values() ?? [])].find((i) => i.issue === nodeId);
    const out: Record<string, string> = {};
    for (const [fieldId, optionId] of item?.values ?? []) {
      const field = board?.fields.find((f) => f.id === fieldId);
      const option = field?.options.find((o) => o.id === optionId);
      if (field && option) out[field.name] = option.name;
    }
    return out;
  }

  async scopes(): Promise<string[] | null> {
    return this.tokenScopes;
  }

  async listIssues(repo: string, boardId: string | null): Promise<RawIssue[]> {
    this.requireBoardScope(boardId);
    const issues = this.issues.filter((i) => i.repo === repo);
    this.charge(`listIssues ${repo}`, 4 * Math.max(1, Math.ceil(issues.length / 50)));
    return issues.map((i) => this.raw(i, boardId));
  }

  async changedIssues(repo: string, since: string | null, boardId: string | null): Promise<ChangedIssues> {
    this.requireBoardScope(boardId);
    const all = this.issues.filter((i) => i.repo === repo);
    const issues = all
      .map((i) => this.raw(i, boardId))
      .filter((i) => since === null || Date.parse(i.updatedAt) >= Date.parse(since));
    this.charge(`changedIssues ${repo}`, Math.max(1, Math.ceil(issues.length / 10)));
    return { issues, total: all.length };
  }

  async issuesByNodeId(
    ids: string[],
    boardId: string | null,
  ): Promise<Array<{ repo: string; issue: RawIssue }>> {
    this.requireBoardScope(boardId);
    this.charge("issuesByNodeId", 4 * Math.ceil(ids.length / 50));
    return this.issues
      .filter((i) => ids.includes(i.nodeId))
      .map((i) => ({ repo: i.repo, issue: this.raw(i, boardId) }));
  }

  private requireBoardScope(boardId: string | null): void {
    if (boardId !== null) this.requireProjectScope();
  }

  private raw(i: FakeIssue, boardId: string | null): RawIssue {
    const board = this.boards.find((b) => b.id === boardId);
    const item = [...(board?.items.entries() ?? [])].find(([, v]) => v.issue === i.nodeId);
    return {
      nodeId: i.nodeId,
      databaseId: i.databaseId,
      number: i.number,
      url: `https://github.com/${i.repo}/issues/${i.number}`,
      title: i.title,
      body: i.body,
      state: i.state,
      stateReason: i.stateReason,
      updatedAt: this.updatedAt(i.nodeId, i),
      labels: [...i.labels],
      milestone: this.milestoneTitle(i.repo, i.milestone),
      blockedBy: i.blockedBy.flatMap((id) => {
        const b = this.issues.find((x) => x.databaseId === id);
        return b ? [{ repo: b.repo, number: b.number, title: b.title }] : [];
      }),
      boardItem: item && board ? { id: item[0], values: this.boardValues(board.id, i.nodeId) } : null,
    };
  }

  async issuesVersion(repo: string, etag: string | null): Promise<IssuesVersion> {
    this.versionCalls.push(`${repo} ${etag ?? "-"}`);
    // Like GitHub: the issues themselves, not their board values.
    const current = `"${createHash("sha1")
      .update(JSON.stringify(this.issues.filter((i) => i.repo === repo)))
      .digest("hex")}"`;
    return { changed: current !== etag, etag: current, pollSeconds: this.pollInterval };
  }

  async issueCounts(repos: string[]): Promise<number[]> {
    this.charge("issueCounts", 1);
    return repos.map((r) => this.issues.filter((i) => i.repo === r).length);
  }

  async boardItems(board: Board): Promise<BoardItem[]> {
    this.requireProjectScope();
    const items = [...this.board(board.id).items.entries()];
    if (!this.restItems)
      for (let i = 0; i < Math.max(1, Math.ceil(items.length / 100)); i++) this.charge("boardItems", 1);
    // An issue deleted on GitHub takes its item with it.
    return items.flatMap(([id, v]) =>
      this.issues.some((i) => i.nodeId === v.issue)
        ? [{ id, updatedAt: this.updatedAt(id, [...v.values.entries()]), issue: v.issue }]
        : [],
    );
  }

  async createIssue(
    repo: string,
    input: { title: string; body: string; labels: string[]; milestone: number | null; type: string | null },
  ): Promise<{ nodeId: string; databaseId: number; number: number; url: string }> {
    this.writes.push(`createIssue ${repo}`);
    for (const l of input.labels)
      if (!this.labels.get(repo)?.has(l)) throw new Error(`label ${l} does not exist in ${repo}`);
    const id = this.next();
    const number = this.issues.filter((i) => i.repo === repo).length + 1;
    this.issues.push({
      repo,
      nodeId: `I_${id}`,
      databaseId: 1000 + id,
      number,
      title: input.title,
      body: input.body,
      state: "open",
      stateReason: null,
      labels: [...input.labels],
      milestone: input.milestone,
      type: input.type,
      blockedBy: [],
    });
    return {
      nodeId: `I_${id}`,
      databaseId: 1000 + id,
      number,
      url: `https://github.com/${repo}/issues/${number}`,
    };
  }

  async updateIssue(repo: string, number: number, input: IssueWrite): Promise<void> {
    this.writes.push(`updateIssue ${repo}#${number}`);
    const i = this.issue(repo, number);
    if (input.title !== undefined) i.title = input.title;
    if (input.body !== undefined) i.body = input.body;
    if (input.labels !== undefined) i.labels = [...input.labels];
    if (input.milestone !== undefined) i.milestone = input.milestone;
    if (input.state !== undefined) {
      i.state = input.state;
      i.stateReason = input.state === "closed" ? (input.stateReason ?? "completed") : null;
    }
  }

  async listLabels(repo: string): Promise<string[]> {
    return [...(this.labels.get(repo) ?? [])];
  }

  async ensureLabel(repo: string, name: string): Promise<void> {
    const set = this.labels.get(repo) ?? new Set();
    if (!set.has(name)) this.writes.push(`createLabel ${repo} ${name}`);
    set.add(name);
    this.labels.set(repo, set);
  }

  async deleteLabel(repo: string, name: string): Promise<void> {
    this.writes.push(`deleteLabel ${repo} ${name}`);
    this.labels.get(repo)?.delete(name);
    for (const i of this.issues) if (i.repo === repo) i.labels = i.labels.filter((l) => l !== name);
  }

  async milestones(repo: string): Promise<Milestone[]> {
    return [...(this.milestoneList.get(repo) ?? [])];
  }

  async createMilestone(repo: string, title: string): Promise<Milestone> {
    this.writes.push(`createMilestone ${repo} ${title}`);
    const list = this.milestoneList.get(repo) ?? [];
    const number = list.length + 1;
    const milestone = { number, nodeId: `M_${repo}_${number}`, title };
    list.push(milestone);
    this.milestoneList.set(repo, list);
    return milestone;
  }

  /**
   * Links GitHub holds but leaves out of the "blocked by" list (seen on 2026-12-08): adding one again answers 422
   * "Target issue has already been taken". Keyed `<repo>#<number>:<blocker id>`.
   */
  readonly unlistedBlockers = new Set<string>();

  async blockedBy(repo: string, number: number): Promise<number[]> {
    return [...this.issue(repo, number).blockedBy];
  }

  async addBlockedBy(repo: string, number: number, blockerId: number): Promise<void> {
    if (this.unlistedBlockers.has(`${repo}#${number}:${blockerId}`))
      throw Object.assign(
        new Error(
          "An error occurred while adding the blocking issue to the issue. Validation failed: Target issue has already been taken",
        ),
        { status: 422 },
      );
    this.writes.push(`addBlockedBy ${repo}#${number} ${blockerId}`);
    this.issue(repo, number).blockedBy.push(blockerId);
  }

  async removeBlockedBy(repo: string, number: number, blockerId: number): Promise<void> {
    this.writes.push(`removeBlockedBy ${repo}#${number} ${blockerId}`);
    const i = this.issue(repo, number);
    i.blockedBy = i.blockedBy.filter((x) => x !== blockerId);
  }

  async issueTypes(owner: string): Promise<string[]> {
    return this.orgTypes.get(owner) ?? [];
  }

  private requireProjectScope(): void {
    if (this.tokenScopes !== null && !this.tokenScopes.includes("project"))
      throw new Error("INSUFFICIENT_SCOPES: project");
  }

  async findBoard(owner: string, title: string): Promise<Board | null> {
    this.requireProjectScope();
    this.charge("findBoard", 1);
    return this.boards.find((b) => b.owner === owner && b.title === title) ?? null;
  }

  async createBoard(owner: string, title: string): Promise<Board> {
    this.requireProjectScope();
    this.writes.push(`createBoard ${owner} ${title}`);
    const id = `PVT_${this.next()}`;
    const url = `https://github.com/users/${owner}/projects/${this.boards.length + 1}`;
    this.boards.push({ id, title, url, owner, fields: [], items: new Map() });
    return { id, title, url, fields: [] };
  }

  private board(id: string): FakeBoard {
    const b = this.boards.find((x) => x.id === id);
    if (!b) throw new Error(`no board ${id}`);
    return b;
  }

  async createField(boardId: string, name: string, options: string[]): Promise<BoardField> {
    // GitHub refuses a field named like one of a board's built-in fields, whatever the case.
    if (RESERVED_FIELD_NAMES.has(name.toLowerCase()))
      throw new Error(
        "Request failed due to following response errors:\n - Name cannot have a reserved value",
      );
    this.writes.push(`createField ${boardId} ${name}`);
    const field: BoardField = {
      id: `F_${this.next()}`,
      name,
      options: options.map((o) => ({ id: `O_${this.next()}`, name: o })),
    };
    this.board(boardId).fields.push(field);
    return field;
  }

  async setFieldOptions(boardId: string, field: BoardField, options: string[]): Promise<BoardField> {
    this.writes.push(`setFieldOptions ${boardId} ${field.name}`);
    const b = this.board(boardId);
    const current = b.fields.find((f) => f.id === field.id);
    if (!current) throw new Error(`no field ${field.id}`);
    current.options = options.map(
      (o) => current.options.find((x) => x.name === o) ?? { id: `O_${this.next()}`, name: o },
    );
    return { ...current, options: [...current.options] };
  }

  async addToBoard(boardId: string, issueNodeId: string): Promise<string> {
    const b = this.board(boardId);
    const existing = [...b.items.entries()].find(([, v]) => v.issue === issueNodeId);
    if (existing) return existing[0];
    this.writes.push(`addToBoard ${boardId} ${issueNodeId}`);
    const id = `PVTI_${this.next()}`;
    b.items.set(id, { issue: issueNodeId, values: new Map() });
    return id;
  }

  async setFieldValue(boardId: string, itemId: string, fieldId: string, optionId: string): Promise<void> {
    const item = this.board(boardId).items.get(itemId);
    if (!item) throw new Error(`no item ${itemId}`);
    if (item.values.get(fieldId) !== optionId) this.writes.push(`setFieldValue ${itemId} ${fieldId}`);
    item.values.set(fieldId, optionId);
  }

  async clearFieldValue(boardId: string, itemId: string, fieldId: string): Promise<void> {
    const item = this.board(boardId).items.get(itemId);
    if (!item) throw new Error(`no item ${itemId}`);
    if (item.values.has(fieldId)) this.writes.push(`clearFieldValue ${itemId} ${fieldId}`);
    item.values.delete(fieldId);
  }

  /** Batched write requests, in order: how many writes each one carried. */
  batches: number[] = [];
  /** Issues (`repo#number`) whose "blocked by" links cannot be added in a batch. */
  readonly failingLinks = new Set<string>();
  /** Awaited before a batch is applied: a test holds a request in flight, or fails it, here. */
  beforeBatch: ((writes: CardWrite[]) => Promise<void>) | null = null;

  async addManyToBoard(
    boardId: string,
    issueNodeIds: string[],
  ): Promise<Array<{ itemId: string } | { error: string }>> {
    this.batches.push(issueNodeIds.length);
    const out: Array<{ itemId: string }> = [];
    for (const id of issueNodeIds) out.push({ itemId: await this.addToBoard(boardId, id) });
    return out;
  }

  async writeBatch(writes: CardWrite[]): Promise<Array<string | null>> {
    await this.beforeBatch?.(writes);
    this.batches.push(writes.length);
    const results: Array<string | null> = [];
    for (const w of writes) results.push(await this.apply(w));
    return results;
  }

  private byNodeId(nodeId: string): FakeIssue {
    const found = this.issues.find((i) => i.nodeId === nodeId);
    if (!found) throw new Error(`no issue ${nodeId}`);
    return found;
  }

  private async apply(w: CardWrite): Promise<string | null> {
    if (w.kind === "field") {
      if (w.optionId === null) await this.clearFieldValue(w.boardId, w.itemId, w.fieldId);
      else await this.setFieldValue(w.boardId, w.itemId, w.fieldId, w.optionId);
      return null;
    }
    if (w.kind === "blockedBy") {
      if (this.failingLinks.has(`${w.repo}#${w.number}`)) return "Could not add the blocking issue";
      return this.addBlockedBy(w.repo, w.number, w.blockerDatabaseId).then(
        () => null,
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
    }
    const issue = this.byNodeId(w.issueId);
    if (w.kind === "closedAs") {
      await this.updateIssue(issue.repo, issue.number, { state: "closed", stateReason: w.reason });
      return null;
    }
    const milestone = this.milestoneList.get(issue.repo)?.find((m) => m.nodeId === w.milestoneId);
    await this.updateIssue(issue.repo, issue.number, {
      ...(w.body !== undefined ? { body: w.body } : {}),
      ...(milestone ? { milestone: milestone.number } : {}),
    });
    return null;
  }
}
