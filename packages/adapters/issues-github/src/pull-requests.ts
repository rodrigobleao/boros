import type { ChangeRecord, ChangeRecords, ProjectConfig } from "@boros/application";
import { z } from "zod";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API, MAX_PAGES, PAGE_SIZE } from "./constants.ts";
import { commandOf, issueOf } from "./names.ts";
import { attempt, call, listOf, type Paging, type Reach } from "./rest.ts";
import { tokenFrom } from "./token.ts";

/**
 * The status with which GitHub refuses what it was sent. For a new pull request it means, among
 * other things, that the branch has one already, or that the branch holds nothing that its base
 * does not.
 */
const UNPROCESSABLE = 422;

/** The state of a pull request that nobody closed and that did not enter its base. */
const OPEN = "open";

/** A pull request as GitHub answers one, down to what boros reads of it. */
const PullSchema = z.object({
  number: z.number().int(),
  state: z.string(),
  html_url: z.string(),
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
 * The pull request of a branch that a new one could not be opened for: the one that is open, or
 * else one that is over and was of this very commit, which is the record of a change that is
 * already in. GitHub is asked for the pull requests of the branch only, the newest first, and its
 * answer is not taken on trust.
 */
async function standing(
  reach: Reach & Paging,
  repository: string,
  record: ChangeRecord,
): Promise<Pull | undefined> {
  const owner = repository.split("/", 1).join("");
  const filters = { head: `${owner}:${record.head}`, state: "all", sort: "created", direction: "desc" };
  const listed = await listOf(reach, `/repos/${repository}/pulls`, filters, PullsSchema);
  const ofTheBranch = listed.filter((pull) => pull.head.ref === record.head);
  const open = ofTheBranch.find((pull) => pull.state === OPEN);
  return open ?? ofTheBranch.find((pull) => pull.head.sha === record.commit);
}

/**
 * The pull requests of a repository of GitHub, as the record of what enters the trunk of a project.
 * boros opens one for a stream from the branch that holds its verified commit, and GitHub marks it
 * as merged by itself once the trunk holds that commit. Nobody is asked to approve it.
 *
 * Opening may be asked any number of times. A branch has one open pull request: GitHub refuses a
 * second, and then the one that is there gets the title and the text of this asking.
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
    // unobservable: a test would wait ten seconds for a program that says nothing
    const asking = { machine: this.machine, timeoutMs: CREDENTIAL_TIMEOUT_MS };
    const token = await tokenFrom(program, asking);
    return { api: this.api, token, timeoutMs: this.timeoutMs, pageSize: PAGE_SIZE, maxPages: MAX_PAGES };
  }

  async open(project: ProjectConfig, record: ChangeRecord): Promise<string> {
    const asked = project.pullRequests;
    if (asked === undefined) throw new Error(`The project ${project.id} asks for no pull requests.`);
    const { repository } = asked;
    const reach = await this.reach(project);
    const place = `/repos/${repository}/pulls`;
    const { title, head, base } = record;
    const body = `${record.body}${closing(project, repository, record)}`;
    const made = await attempt(reach, "POST", place, JSON.stringify({ title, head, base, body }));
    if (made.kind === "answered") return pullFrom(made.body, `POST ${place}`).html_url;
    if (made.status !== UNPROCESSABLE) throw made.failure;
    const there = await standing(reach, repository, record);
    // Nothing stands for this branch and this commit: what GitHub said of the new one is the answer.
    if (there === undefined) throw made.failure;
    if (there.state !== OPEN) return there.html_url;
    const one = `${place}/${there.number}`;
    const changed = await call(reach, "PATCH", one, JSON.stringify({ title, body }));
    return pullFrom(changed, `PATCH ${one}`).html_url;
  }
}
