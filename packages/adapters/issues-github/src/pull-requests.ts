import type { ChangeRecord, ChangeRecords, ProjectConfig } from "@boros/application";
import type { Place } from "@boros/kernel";
import { z } from "zod";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API, MAX_PAGES, PAGE_SIZE } from "./constants.ts";
import { commandOf, issueOf } from "./shared/names.ts";
import { attempt, call, callWithoutReadingAnswer, listOf, type Paging, type Reach } from "./shared/rest.ts";
import { tokenFrom } from "./shared/token.ts";

/**
 * The status with which GitHub refuses what it was sent. For a closed pull request that is asked
 * to be open again it means that GitHub cannot: its branch is gone, or was pushed over while it
 * was closed, or another is open from that branch.
 */
const UNPROCESSABLE = 422;

/** The state of a pull request that nobody closed and that did not enter its base, and of one that is over. */
const OPEN = "open";
const CLOSED = "closed";

/** What stands between the text of a pull request and the sentence that says why it was closed. */
const PARAGRAPH = "\n\n";

/**
 * A pull request as GitHub answers one, down to what boros reads of it. GitHub shows an empty text
 * as none, and a pull request that is over as merged only when its change entered the base.
 */
const PullSchema = z.object({
  number: z.number().int(),
  state: z.string(),
  html_url: z.string(),
  body: z.string().nullable(),
  merged_at: z.string().nullable(),
  head: z.object({ ref: z.string(), sha: z.string() }),
});
type Pull = z.infer<typeof PullSchema>;

const PullsSchema = z.array(PullSchema);

export type GitHubPullRequestsOptions = {
  /** Where the API of GitHub is. A test names a server of its own. */
  readonly api?: string;
  /** How long GitHub may take to answer one call. */
  readonly timeoutMs?: number;
  /** The variables of the machine, of which the credential program gets two. */
  readonly machine?: Readonly<Record<string, string | undefined>>;
};

/** The pull request that GitHub answered a call with. An answer that is none is an error that names the call. */
function pullFrom(answered: unknown, asked: string): Pull {
  const read = PullSchema.safeParse(answered);
  if (read.success) return read.data;
  throw new Error(`GitHub answered ${asked} with something that is not the pull request it was asked for.`);
}

/** Where a pull request is seen: the address of its page as GitHub gave it, never one made here, and its number. */
function pageOf(pull: Pull): Place {
  return { address: pull.html_url, number: pull.number };
}

/**
 * The line that makes GitHub show a pull request in the issue that asked for its change, and close
 * that issue when the change is in. Only for a stream that the issue opened: a stream is the one
 * of an issue when the command that opened it is the command of that issue, and one that only has
 * the name of an issue closes nothing. An issue of another repository is named with its
 * repository, since a bare number would be an issue of the repository of the pull request.
 */
function closing(project: ProjectConfig, repository: string, record: ChangeRecord): string {
  const asked = project.issues;
  const issue = issueOf(record.stream);
  if (asked === undefined || issue === undefined) return "";
  if (record.openedBy !== commandOf(asked.repository, issue)) return "";
  const here = asked.repository.toLowerCase() === repository.toLowerCase();
  return `\n\nCloses ${here ? "" : asked.repository}#${issue}`;
}

/**
 * The pull requests of a branch, the newest first. GitHub is asked for the ones of the branch
 * only, and its answer is not taken on trust.
 */
async function ofTheBranch(reach: Reach & Paging, repository: string, head: string): Promise<Pull[]> {
  const owner = repository.split("/", 1).join("");
  const filters = { head: `${owner}:${head}`, state: "all", sort: "created", direction: "desc" };
  const listed = await listOf(reach, `/repos/${repository}/pulls`, filters, PullsSchema);
  return listed.filter((pull) => pull.head.ref === head);
}

/** The repository whose pull requests a project asks for. */
function repositoryOf(project: ProjectConfig): string {
  const asked = project.pullRequests;
  if (asked === undefined) throw new Error(`The project ${project.id} asks for no pull requests.`);
  return asked.repository;
}

/**
 * The pull requests of a repository of GitHub, as the record of what enters the trunk of a project.
 * boros opens one for a stream from the branch that holds its verified commit, and GitHub marks it
 * as merged by itself once the trunk holds that commit. Nobody is asked to approve it.
 *
 * Opening may be asked any number of times, and keeps the first pull request of a stream. A branch
 * has one open pull request, which gets the title and the text of this asking. One that was closed
 * and did not enter is opened again, and only when GitHub cannot do that is a new one opened
 * beside it. One that entered at this very commit is left as it is.
 *
 * Closing, for a stream that will not enter, may be asked any number of times too: it closes the
 * open pull request of the branch and adds why to its text, in one call, and finds none open after.
 */
export class GitHubPullRequests implements ChangeRecords {
  private readonly api: string;
  private readonly timeoutMs: number;
  private readonly machine: Readonly<Record<string, string | undefined>>;

  constructor({
    api = GITHUB_API,
    timeoutMs = CALL_TIMEOUT_MS,
    machine = process.env,
  }: GitHubPullRequestsOptions = {}) {
    this.api = api;
    this.timeoutMs = timeoutMs;
    this.machine = machine;
  }

  /** What a call needs. The secret is asked of the program of the project each time, and kept nowhere. */
  private async reach(project: ProjectConfig): Promise<Reach & Paging> {
    const program = project.remote?.credentials;
    if (program === undefined) {
      throw new Error(`The project ${project.id} names no program that hands over the secret of github.com.`);
    }
    // unobservable: duration: a test would wait ten seconds for a program that says nothing
    const asking = { machine: this.machine, timeoutMs: CREDENTIAL_TIMEOUT_MS };
    const token = await tokenFrom(program, asking);
    return { api: this.api, token, timeoutMs: this.timeoutMs, pageSize: PAGE_SIZE, maxPages: MAX_PAGES };
  }

  async open(project: ProjectConfig, record: ChangeRecord): Promise<Place> {
    const repository = repositoryOf(project);
    const reach = await this.reach(project);
    const place = `/repos/${repository}/pulls`;
    const { title, head, base } = record;
    const body = `${record.body}${closing(project, repository, record)}`;
    const listed = await ofTheBranch(reach, repository, head);
    const open = listed.find((pull) => pull.state === OPEN);
    if (open !== undefined) {
      const one = `${place}/${open.number}`;
      const changed = await call(reach, "PATCH", one, JSON.stringify({ title, body }));
      return pageOf(pullFrom(changed, `PATCH ${one}`));
    }
    const entered = listed.find((pull) => pull.merged_at !== null && pull.head.sha === record.commit);
    if (entered !== undefined) return pageOf(entered);
    const [newest] = listed;
    if (newest !== undefined && newest.merged_at === null) {
      const one = `${place}/${newest.number}`;
      const again = await attempt(reach, "PATCH", one, JSON.stringify({ state: OPEN, title, body }));
      if (again.kind === "answered") return pageOf(pullFrom(again.body, `PATCH ${one}`));
      if (again.status !== UNPROCESSABLE) throw again.failure;
    }
    const made = await call(reach, "POST", place, JSON.stringify({ title, head, base, body }));
    return pageOf(pullFrom(made, `POST ${place}`));
  }

  /**
   * Closes the open pull request of a branch, with a sentence that says why after its text. A
   * branch that has none open, because none was opened, or it was closed, or it entered, is left
   * as it is.
   */
  async close(project: ProjectConfig, head: string, reason: string): Promise<void> {
    const repository = repositoryOf(project);
    const reach = await this.reach(project);
    const listed = await ofTheBranch(reach, repository, head);
    const open = listed.find((pull) => pull.state === OPEN);
    if (open === undefined) return;
    const body = open.body ? `${open.body}${PARAGRAPH}${reason}` : reason;
    await callWithoutReadingAnswer(
      reach,
      "PATCH",
      `/repos/${repository}/pulls/${open.number}`,
      JSON.stringify({ state: CLOSED, body }),
    );
  }
}
