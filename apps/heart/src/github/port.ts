/**
 * The GitHub operations card storage needs, as one boundary: Octokit in production (octokit-issues.ts), a fake in
 * tests. Repositories are `owner/name`.
 */

export interface IssueRef {
  repo: string;
  number: number;
  title: string;
}

export interface RawIssue {
  /** GraphQL node id (the board adds items by it). */
  nodeId: string;
  /** REST id (issue dependencies point to it). */
  databaseId: number;
  number: number;
  url: string;
  title: string;
  body: string;
  state: "open" | "closed";
  stateReason: string | null;
  labels: string[];
  milestone: string | null;
  blockedBy: IssueRef[];
  /** The issue's item on the board asked for, with its single-select values by field name. */
  boardItem: { id: string; values: Record<string, string> } | null;
}

export interface BoardField {
  id: string;
  name: string;
  options: Array<{ id: string; name: string }>;
}

export interface Board {
  id: string;
  title: string;
  fields: BoardField[];
}

export interface IssueWrite {
  title?: string;
  body?: string;
  /** Replaces the issue's labels. */
  labels?: string[];
  /** Milestone number; null removes it. */
  milestone?: number | null;
  state?: "open" | "closed";
  stateReason?: "completed" | "not_planned" | null;
}

/** One write of a batch: each is a GraphQL mutation. */
export type CardWrite =
  /** A board item's single-select field; `optionId: null` clears it. */
  | { kind: "field"; boardId: string; itemId: string; fieldId: string; optionId: string | null }
  | { kind: "issue"; issueId: string; body?: string; milestoneId?: string }
  /** Change why a closed issue was closed. */
  | { kind: "closedAs"; issueId: string; reason: "completed" | "not_planned" }
  | {
      kind: "blockedBy";
      repo: string;
      number: number;
      issueId: string;
      blockerId: string;
      blockerDatabaseId: number;
    };

export interface Milestone {
  number: number;
  nodeId: string;
  title: string;
}

/** The answer to a conditional request on a repository's issues. */
export interface IssuesVersion {
  /** False when GitHub answered 304 Not Modified to the ETag sent. */
  changed: boolean;
  /** The ETag to send next time; null when GitHub sent none. */
  etag: string | null;
  /** GitHub's `x-poll-interval` in seconds, when it sent one. */
  pollSeconds: number | null;
}

export interface GitHubIssues {
  /** OAuth scopes of the token; null when GitHub does not say (fine-grained tokens). */
  scopes(): Promise<string[] | null>;
  /** Every issue of a repository (no pull requests); `boardId` also reads its item on that board. */
  listIssues(repo: string, boardId: string | null): Promise<RawIssue[]>;
  /**
   * Whether any issue of a repository changed since `etag` (a conditional request: a 304 costs no rate limit).
   * Board field values are not issue changes: GitHub does not report them here.
   */
  issuesVersion(repo: string, etag: string | null): Promise<IssuesVersion>;
  /**
   * What the issues' ETag misses, as an opaque fingerprint: each repository's issue count (a deleted issue) and,
   * with a board, when its items last changed (a card moved on the board). Equal fingerprints: nothing of that changed.
   */
  cardsFingerprint(repos: string[], boardId: string | null): Promise<string>;
  createIssue(
    repo: string,
    input: { title: string; body: string; labels: string[]; milestone: number | null; type: string | null },
  ): Promise<{ nodeId: string; databaseId: number; number: number; url: string }>;
  updateIssue(repo: string, number: number, input: IssueWrite): Promise<void>;
  listLabels(repo: string): Promise<string[]>;
  ensureLabel(repo: string, name: string): Promise<void>;
  deleteLabel(repo: string, name: string): Promise<void>;
  milestones(repo: string): Promise<Milestone[]>;
  createMilestone(repo: string, title: string): Promise<Milestone>;
  /** REST ids of the issues blocking this one. */
  blockedBy(repo: string, number: number): Promise<number[]>;
  addBlockedBy(repo: string, number: number, blockerId: number): Promise<void>;
  removeBlockedBy(repo: string, number: number, blockerId: number): Promise<void>;
  /** The owner's issue types; empty for a personal account or an organization without them. */
  issueTypes(owner: string): Promise<string[]>;
  findBoard(owner: string, title: string): Promise<Board | null>;
  /** A new private board owned by `owner`. */
  createBoard(owner: string, title: string): Promise<Board>;
  createField(boardId: string, name: string, options: string[]): Promise<BoardField>;
  /** Replace a field's options with `options` (existing ones keep their values). */
  setFieldOptions(boardId: string, field: BoardField, options: string[]): Promise<BoardField>;
  /** The issue's item on the board, added if missing. */
  addToBoard(boardId: string, issueNodeId: string): Promise<string>;
  setFieldValue(boardId: string, itemId: string, fieldId: string, optionId: string): Promise<void>;
  clearFieldValue(boardId: string, itemId: string, fieldId: string): Promise<void>;
  /** Add many issues to a board in one request: per issue, its item id or why it was not added. */
  addManyToBoard(
    boardId: string,
    issueNodeIds: string[],
  ): Promise<Array<{ itemId: string } | { error: string }>>;
  /**
   * Many writes in one request, run in order; a write that fails does not stop the others. Per write: null, or why it
   * failed. Rejects when the request itself fails.
   */
  writeBatch(writes: CardWrite[]): Promise<Array<string | null>>;
}
