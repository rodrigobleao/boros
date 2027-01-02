import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { MS_PER_SECOND } from "@boros/kernel";
import { BLOCKS_OF_ISSUE, countBlocksAsGitHub, type FakeBlock, listBlocksAsGitHub } from "./fake-blocks.ts";
import { FakePulls } from "./fake-pulls.ts";

/** An issue as the server of the tests keeps it. */
export type FakeIssue = {
  readonly number: number;
  title: string;
  body: string;
  /** Who opened it. Nobody, for an account that is gone. */
  user: string | null;
  labels: string[];
  state: "open" | "closed";
  stateReason: string | null;
  pullRequest: boolean;
  /** The texts of its comments, in the order they were written. */
  readonly comments: string[];
  readonly commentedBy: Map<number, string>;
  readonly commentedAt: Map<number, string>;
  readonly blockedBy: FakeBlock[];
  readonly createdAt: string;
  updatedAt: string;
};

/** A call that the server received. */
export type FakeCall = {
  readonly method: string;
  /** The path with what was asked after it, as it was sent. */
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
};

/** What the server answers when a test tells it to fail. `silence` is no answer at all. */
export type FakeAnswer =
  | "silence"
  | {
      readonly status: number;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
      readonly breaksOff?: boolean;
      readonly neverEnds?: boolean;
    };

function writeBodyAsText({ body }: Exclude<FakeAnswer, "silence">): string {
  return typeof body === "string" ? body : JSON.stringify(body ?? {});
}

function cutBodyInTheMiddle(answer: FakeAnswer): FakeAnswer {
  if (answer === "silence") return answer;
  const whole = writeBodyAsText(answer);
  return { ...answer, body: whole.slice(0, Math.ceil(whole.length / 2)), breaksOff: true };
}

const LISTED = /^\/repos\/([^/]+\/[^/]+)\/issues$/;
const COMMENTS = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/;
const ONE = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/;
const REPOSITORY = /^\/repos\/([^/]+\/[^/]+)$/;
const CHECK_RUNS = /^\/repos\/([^/]+\/[^/]+)\/commits\/[^/]+\/check-runs$/;

const CHECK_SUITES = /^\/repos\/([^/]+\/[^/]+)\/commits\/[^/]+\/check-suites$/;

/** What GitHub gives of a list when the call does not say how much. */
const DEFAULT_PAGE_SIZE = 30;

const NOT_FOUND = { status: 404, body: { message: "Not Found" } };

function paged<Item>(items: readonly Item[], asked: URLSearchParams): Item[] {
  const size = Number(asked.get("per_page") ?? DEFAULT_PAGE_SIZE);
  const page = Math.max(1, Number(asked.get("page") ?? 1));
  return items.slice((page - 1) * size, page * size);
}

/**
 * A server on this machine that plays the few calls of GitHub that boros makes: the list of the
 * issues of a repository, the comments of an issue, a new comment, closing an issue, and the pull
 * requests of a repository, which `pulls` holds. It takes one secret, and writes down every call.
 */
export class FakeGitHub {
  /** Every call that arrived, in order, also the ones that were refused. */
  readonly calls: FakeCall[] = [];
  /** The secret that the server takes. A call with another is refused. */
  token = "the-secret-of-the-test";
  /** What the server answers in place of doing what it is asked, when a test wants it to fail. */
  answer: (call: FakeCall) => FakeAnswer | undefined = () => undefined;
  cutsBodyOfAnswerTo: (call: FakeCall) => boolean = () => false;
  /** Whether the server gives only the issues it is asked for. One that does not gives them all. */
  filters = true;
  /**
   * The scopes of the secret, as GitHub says them in a header of every answer to a token of the
   * older kind. Nothing, for a token of a kind that GitHub says no scopes of.
   */
  scopes: string | null = "repo";
  /** What the account of the secret may do in a repository, as GitHub says it there. Nothing, when it does not say. */
  permissions: Readonly<Record<string, boolean>> | undefined = { pull: true, triage: true, push: true };
  /** The pull requests of the repositories, and what a test says of the branches they come from. */
  readonly pulls = new FakePulls();
  private instants = 0;
  private readonly repositories = new Map<string, FakeIssue[]>();
  private readonly server: Server;
  private address = "";

  private constructor() {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const call = {
          method: request.method ?? "",
          path: request.url ?? "",
          headers: request.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        this.calls.push(call);
        const answer = this.answer(call) ?? this.play(call);
        this.reply(response, this.cutsBodyOfAnswerTo(call) ? cutBodyInTheMiddle(answer) : answer);
      });
    });
  }

  static async start(): Promise<FakeGitHub> {
    const github = new FakeGitHub();
    await new Promise<void>((resolve) => github.server.listen(0, "127.0.0.1", resolve));
    const address = github.server.address();
    if (address === null || typeof address === "string") throw new Error("The server has no port.");
    github.address = `http://127.0.0.1:${address.port}`;
    return github;
  }

  /** Where the server listens. */
  get url(): string {
    return this.address;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** Someone opens an issue in a repository. Answers the issue, which a test may go on changing. */
  open(
    repository: string,
    parts: Partial<Omit<FakeIssue, "number" | "comments" | "commentedBy" | "commentedAt" | "blockedBy">> = {},
  ): FakeIssue {
    const issues = this.repositories.get(repository) ?? [];
    const createdAt = this.nextInstant();
    const issue: FakeIssue = {
      // GitHub numbers the issues and the pull requests of a repository together.
      number: issues.length + this.pulls.of(repository).length + 1,
      title: "Sell books",
      body: "",
      user: "ana",
      labels: ["boros"],
      state: "open",
      stateReason: null,
      pullRequest: false,
      createdAt,
      updatedAt: createdAt,
      ...parts,
      comments: [],
      commentedBy: new Map(),
      commentedAt: new Map(),
      blockedBy: [],
    };
    this.repositories.set(repository, [...issues, issue]);
    return issue;
  }

  private nextInstant(): string {
    this.instants += 1;
    return new Date(this.instants * MS_PER_SECOND).toISOString().replace(".000Z", "Z");
  }

  change(
    issue: FakeIssue,
    words: Partial<Pick<FakeIssue, "title" | "body" | "labels" | "state" | "stateReason">>,
  ): void {
    Object.assign(issue, words, { updatedAt: this.nextInstant() });
  }

  comment(issue: FakeIssue, by: string, text: string): void {
    issue.commentedBy.set(issue.comments.length, by);
    issue.updatedAt = this.nextInstant();
    issue.commentedAt.set(issue.comments.length, issue.updatedAt);
    issue.comments.push(text);
  }

  /** The issues of a repository, the oldest first. */
  issuesOf(repository: string): readonly FakeIssue[] {
    return this.repositories.get(repository) ?? [];
  }

  /** The calls that arrived, each as its method and its path. */
  asked(): string[] {
    return this.calls.map((call) => `${call.method} ${call.path}`);
  }

  private reply(response: ServerResponse, answer: FakeAnswer): void {
    if (answer === "silence") return;
    const scopes = this.scopes === null ? {} : { "x-oauth-scopes": this.scopes };
    response.writeHead(answer.status, { "content-type": "application/json", ...scopes, ...answer.headers });
    const sent = writeBodyAsText(answer);
    if (answer.breaksOff) response.write(sent, () => response.destroy());
    else if (answer.neverEnds) response.write(sent);
    else response.end(sent);
  }

  private play(call: FakeCall): FakeAnswer {
    if (call.headers.authorization !== `Bearer ${this.token}`) {
      return { status: 401, body: { message: "Bad credentials" } };
    }
    const url = new URL(call.path, this.address);
    const issuesOf = (repository: string) => this.issuesOf(repository).length;
    const pulls = this.pulls.play(url, { method: call.method, written: this.written(call) }, issuesOf);
    if (pulls) return pulls;
    const listed = LISTED.exec(url.pathname);
    if (listed && call.method === "GET") return this.list(listed[1] ?? "", url.searchParams);
    const read = call.method === "GET" ? this.about(url.pathname) : undefined;
    if (read) return read;
    const one = COMMENTS.exec(url.pathname) ?? BLOCKS_OF_ISSUE.exec(url.pathname) ?? ONE.exec(url.pathname);
    const issue = this.issuesOf(one?.[1] ?? "").find((each) => each.number === Number(one?.[2]));
    if (!issue) return NOT_FOUND;
    if (BLOCKS_OF_ISSUE.test(url.pathname)) {
      const blocks = listBlocksAsGitHub(one?.[1] ?? "", this.issuesOf(one?.[1] ?? ""), issue);
      return { status: 200, body: paged(blocks, url.searchParams) };
    }
    if (COMMENTS.test(url.pathname)) return this.comments(issue, call, url.searchParams);
    return call.method === "PATCH" ? this.patch(issue, call) : NOT_FOUND;
  }

  /** What is read of a repository itself, and of the checks of a commit: none was started, unless a test says otherwise. */
  private about(path: string): FakeAnswer | undefined {
    const repository = REPOSITORY.exec(path)?.[1];
    if (repository !== undefined) {
      const permissions = this.permissions === undefined ? {} : { permissions: this.permissions };
      return { status: 200, body: { full_name: repository, ...permissions } };
    }
    if (CHECK_SUITES.test(path)) return { status: 200, body: { total_count: 0, check_suites: [] } };
    return CHECK_RUNS.test(path) ? { status: 200, body: { total_count: 0, check_runs: [] } } : undefined;
  }

  private list(repository: string, asked: URLSearchParams): FakeAnswer {
    const label = asked.get("labels")?.toLowerCase();
    const state = asked.get("state") ?? "open";
    const wanted = this.issuesOf(repository).filter((issue) => {
      if (!this.filters) return true;
      const carries = label === undefined || issue.labels.some((each) => each.toLowerCase() === label);
      return carries && (state === "all" || issue.state === state);
    });
    const ordered = asked.get("direction") === "asc" ? wanted : [...wanted].reverse();
    const body = paged(ordered, asked).map((issue) => ({
      number: issue.number,
      state: issue.state,
      title: issue.title,
      body: issue.body === "" ? null : issue.body,
      user: issue.user === null ? null : { login: issue.user },
      labels: issue.labels.map((name) => ({ name })),
      comments: issue.comments.length,
      created_at: issue.createdAt,
      updated_at: issue.updatedAt,
      issue_dependencies_summary: countBlocksAsGitHub(this.issuesOf(repository), issue),
      html_url: `https://github.com/${repository}/issues/${issue.number}`,
      ...(issue.pullRequest ? { pull_request: { url: "https://example.test/pull" } } : {}),
    }));
    return { status: 200, body };
  }

  private comments(issue: FakeIssue, call: FakeCall, asked: URLSearchParams): FakeAnswer {
    if (call.method === "GET") {
      return {
        status: 200,
        body: paged([...issue.comments.entries()], asked).map(([id, body]) => {
          const login = issue.commentedBy.get(id) ?? "the-account-of-boros";
          const created_at = issue.commentedAt.get(id) ?? issue.updatedAt;
          return { id, body, user: { login }, created_at };
        }),
      };
    }
    if (call.method !== "POST") return NOT_FOUND;
    const written = this.written(call);
    if (typeof written?.["body"] !== "string") return { status: 422, body: { message: "Validation Failed" } };
    issue.comments.push(written["body"]);
    return { status: 201, body: { id: issue.comments.length, body: written["body"] } };
  }

  private patch(issue: FakeIssue, call: FakeCall): FakeAnswer {
    const written = this.written(call);
    if (written?.["state"] !== "closed") return { status: 422, body: { message: "Validation Failed" } };
    issue.state = "closed";
    issue.stateReason = typeof written["state_reason"] === "string" ? written["state_reason"] : "completed";
    return { status: 200, body: { number: issue.number, state: issue.state } };
  }

  /** What a call wrote, when it wrote JSON and said so. */
  private written(call: FakeCall): Record<string, unknown> | undefined {
    if (call.headers["content-type"] !== "application/json") return undefined;
    try {
      const parsed: unknown = JSON.parse(call.body);
      return typeof parsed === "object" && parsed !== null
        ? Object.fromEntries(Object.entries(parsed))
        : undefined;
    } catch {
      return undefined;
    }
  }
}
