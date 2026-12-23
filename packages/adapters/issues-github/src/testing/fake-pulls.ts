/** A pull request as the server of the tests keeps it. */
export type FakePull = {
  readonly number: number;
  title: string;
  body: string;
  /** The branch it comes from, and the branch it would enter. */
  readonly head: string;
  readonly base: string;
  /** The commit that its branch held when it was opened, or when it was last read while open. */
  sha: string;
  state: "open" | "closed";
  merged: boolean;
};

/** What the pull requests answer a call with. The server of the tests sends it as it is. */
type Answer = { readonly status: number; readonly body: unknown };

/** A call, down to what the pull requests read of it. */
type Asked = { readonly method: string; readonly written: Record<string, unknown> | undefined };

const LISTED = /^\/repos\/([^/]+\/[^/]+)\/pulls$/;
const ONE = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/;

const NOT_FOUND = { status: 404, body: { message: "Not Found" } };

/** How GitHub refuses a pull request that it cannot make, with what it found wrong. */
function invalid(...errors: object[]): Answer {
  return { status: 422, body: { message: "Validation Failed", errors } };
}

/**
 * The pull requests of the server that plays GitHub: opening one, listing the ones of a branch,
 * changing the title and the text of one, closing one and opening it again. Like GitHub, it opens
 * no second pull request for a branch that has one open, and none for a branch that holds nothing
 * its base does not, and it shows an empty text as none.
 *
 * Closing one leaves it not merged and at the commit it had, and closing one that is closed
 * already answers as it is. Like GitHub, it opens a closed one again only when it is not merged,
 * its branch is still there, no other is open from that branch, and the branch was not pushed
 * over while it was closed: the commit of the branch has to come after the one the pull request
 * had. A call that is refused changes nothing, not even the title or the text it carried.
 *
 * It sees no repository of git. A test says which commit a branch holds, with `put` or by naming
 * its own way to tell in `commitAt`, says that a base took a commit with `land` or by naming its
 * own way to tell in `holds`, and says which commit comes after which in `follows`. Like GitHub,
 * it shows a pull request as merged once its base holds its commit. It does not play what GitHub
 * does to an open pull request whose branch is taken away, nor the order in which GitHub notices
 * what it is sent.
 */
export class FakePulls {
  /** The commit that a branch of a repository holds, or nothing for a branch that is not there. */
  commitAt: (repository: string, branch: string) => string | undefined = (repository, branch) =>
    this.branches.get(`${repository}:${branch}`);
  private readonly branches = new Map<string, string>();
  /** Whether a branch that pull requests enter holds a commit already: a branch at such a commit has nothing to bring. */
  holds: (repository: string, base: string, commit: string) => boolean = (_repository, _base, commit) =>
    this.entered.has(commit);
  private readonly entered = new Set<string>();
  /** Whether a commit comes after another one, as a branch that only moved forward does. Here, only a commit after itself. */
  follows: (repository: string, commit: string, earlier: string) => boolean = (
    _repository,
    commit,
    earlier,
  ) => commit === earlier;
  private readonly repositories = new Map<string, FakePull[]>();

  /** Someone pushes a commit to a branch of a repository. */
  put(repository: string, branch: string, commit: string): void {
    this.branches.set(`${repository}:${branch}`, commit);
  }

  /** The base of a pull request takes its commit: it is shown as merged from then on, and is open no more. */
  land(pull: FakePull): void {
    this.entered.add(pull.sha);
  }

  /**
   * A pull request as it is now. An open one follows its branch, and is merged once its base holds
   * its commit. One that is over keeps the commit it had.
   */
  private current(repository: string, pull: FakePull): FakePull {
    if (pull.state !== "open") return pull;
    pull.sha = this.commitAt(repository, pull.head) ?? pull.sha;
    if (this.holds(repository, pull.base, pull.sha)) {
      pull.state = "closed";
      pull.merged = true;
    }
    return pull;
  }

  /** The pull requests of a repository as they are now, the oldest first. */
  of(repository: string): readonly FakePull[] {
    return (this.repositories.get(repository) ?? []).map((pull) => this.current(repository, pull));
  }

  /**
   * What the pull requests answer a call with, or nothing when the call is not about them.
   * `taken` is how many numbers the repository gave to its issues, which share them with these.
   */
  play(path: URL, call: Asked, taken: (repository: string) => number): Answer | undefined {
    const listed = LISTED.exec(path.pathname);
    const repository = listed?.[1] ?? "";
    if (listed && call.method === "GET") return this.list(repository, path.searchParams);
    if (listed && call.method === "POST") return this.open(repository, call, taken(repository));
    const one = ONE.exec(path.pathname);
    if (!one) return undefined;
    const pull = this.of(one[1] ?? "").find((each) => each.number === Number(one[2]));
    return pull && call.method === "PATCH" ? this.change(one[1] ?? "", pull, call) : NOT_FOUND;
  }

  private shown(repository: string, pull: FakePull): object {
    return {
      number: pull.number,
      state: pull.state,
      title: pull.title,
      body: pull.body === "" ? null : pull.body,
      html_url: `https://github.com/${repository}/pull/${pull.number}`,
      head: { ref: pull.head, sha: pull.sha },
      base: { ref: pull.base },
      merged_at: pull.merged ? "2026-01-01T00:00:00Z" : null,
    };
  }

  private list(repository: string, asked: URLSearchParams): Answer {
    const [owner] = repository.split("/");
    const head = asked.get("head");
    const state = asked.get("state") ?? "open";
    const wanted = this.of(repository).filter(
      (pull) =>
        (head === null || head === `${owner}:${pull.head}`) && (state === "all" || pull.state === state),
    );
    const ordered = asked.get("direction") === "asc" ? wanted : [...wanted].reverse();
    const size = Number(asked.get("per_page") ?? 30);
    const page = Math.max(1, Number(asked.get("page") ?? 1));
    const body = ordered.slice((page - 1) * size, page * size).map((pull) => this.shown(repository, pull));
    return { status: 200, body };
  }

  private open(repository: string, call: Asked, taken: number): Answer {
    const { title, head, base, body } = call.written ?? {};
    if (typeof title !== "string" || title === "" || typeof head !== "string" || typeof base !== "string") {
      return invalid({ resource: "PullRequest", code: "missing_field" });
    }
    const sha = this.commitAt(repository, head);
    if (sha === undefined) return invalid({ resource: "PullRequest", field: "head", code: "invalid" });
    const [owner] = repository.split("/");
    const pulls = this.of(repository);
    if (pulls.some((pull) => pull.head === head && pull.state === "open")) {
      return invalid({ code: "custom", message: `A pull request already exists for ${owner}:${head}.` });
    }
    if (this.holds(repository, base, sha)) {
      return invalid({ code: "custom", message: `No commits between ${base} and ${head}` });
    }
    const pull: FakePull = {
      number: taken + pulls.length + 1,
      title,
      body: typeof body === "string" ? body : "",
      head,
      base,
      sha,
      state: "open",
      merged: false,
    };
    this.repositories.set(repository, [...pulls, pull]);
    return { status: 201, body: this.shown(repository, pull) };
  }

  private change(repository: string, pull: FakePull, call: Asked): Answer {
    const { title, body, state } = call.written ?? {};
    const reopened = state === "open" && pull.state !== "open";
    const refused = reopened ? this.reopening(repository, pull) : undefined;
    if (refused !== undefined) return refused;
    if (typeof title === "string") pull.title = title;
    if (typeof body === "string") pull.body = body;
    if (state === "closed") pull.state = "closed";
    if (reopened) pull.state = "open";
    return { status: 200, body: this.shown(repository, this.current(repository, pull)) };
  }

  /** Why GitHub would not open a closed pull request again, or nothing when it would. */
  private reopening(repository: string, pull: FakePull): Answer | undefined {
    const refused = (why: string) =>
      invalid({ code: "custom", field: "state", message: `state cannot be changed. ${why}` });
    if (pull.merged) return refused("The pull request has been merged.");
    const sha = this.commitAt(repository, pull.head);
    if (sha === undefined) return refused(`The ${pull.head} branch has been deleted.`);
    if (!this.follows(repository, sha, pull.sha))
      return refused(`The ${pull.head} branch was force-pushed or recreated.`);
    const others = this.of(repository).filter((each) => each.head === pull.head && each.state === "open");
    if (others.length > 0) return refused(`A pull request already exists for ${pull.head}.`);
    return undefined;
  }
}
