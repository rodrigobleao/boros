import {
  type Inbox,
  type Notice,
  type NoticeOfNoStream,
  type Notifier,
  type ProjectConfig,
  saidBy,
  subjectThatMayWorkAgain,
  type Troubles,
  type WaitingRequest,
} from "@boros/application";
import { ActorIdSchema, type Tier, TierSchema } from "@boros/kernel";
import { z } from "zod";
import {
  AUTONOMY_LABEL,
  CALL_TIMEOUT_MS,
  CREDENTIAL_TIMEOUT_MS,
  GITHUB_API,
  MAX_PAGES,
  PAGE_SIZE,
} from "../constants.ts";
import { commandOf, issueOf, streamOf } from "../shared/names.ts";
import { callWithoutReadingAnswer, listOf, type Paging, type Reach } from "../shared/rest.ts";
import { tokenFrom } from "../shared/token.ts";
import {
  markOf,
  overComment,
  TAKEN_MARK,
  TOO_LONG_MARK,
  takenComment,
  writeTooLongComment,
} from "./comments.ts";
import { visibleTextOf } from "./visible.ts";

/**
 * An issue as GitHub lists it, down to what boros reads of it. A pull request is listed among the
 * issues, and says that it is one.
 */
export const IssueSchema = z.object({
  number: z.number().int().positive(),
  state: z.string(),
  title: z.string(),
  body: z.string().nullish(),
  /** Nobody, for an account that is gone. */
  user: z.object({ login: z.string() }).nullable(),
  labels: z.array(z.object({ name: z.string() })),
  pull_request: z.unknown().optional(),
  /** The address of the page of the issue. It is handed on as GitHub gave it, and never made here. */
  html_url: z.string().nullish(),
});
type Issue = z.infer<typeof IssueSchema>;

const IssuesSchema = z.array(IssueSchema);

const CommentsSchema = z.array(z.object({ body: z.string().nullish() }));

export type GitHubIssuesOptions = {
  /** Where the API of GitHub is. A test names a server of its own. */
  readonly api?: string;
  /** How long GitHub may take to answer one call, and the credential program to hand over the secret. */
  readonly timeoutMs?: number;
  readonly credentialTimeoutMs?: number;
  /** How many entries of a list are asked for at a time, and how many times at most. */
  readonly pageSize?: number;
  readonly maxPages?: number;
  /** The variables of the machine, of which the credential program gets two. */
  readonly machine?: Readonly<Record<string, string | undefined>>;
  /** Where an issue that is read wrong is told: a label that names no tier, a title that is empty. */
  readonly troubles?: Troubles;
};

export type WaysToGitHub = Required<Omit<GitHubIssuesOptions, "troubles">>;

export function chooseWaysToGitHub({
  api = GITHUB_API,
  timeoutMs = CALL_TIMEOUT_MS,
  credentialTimeoutMs = CREDENTIAL_TIMEOUT_MS,
  pageSize = PAGE_SIZE,
  maxPages = MAX_PAGES,
  machine = process.env,
}: Omit<GitHubIssuesOptions, "troubles">): WaysToGitHub {
  return { api, timeoutMs, credentialTimeoutMs, pageSize, maxPages, machine };
}

export async function reachIssuesOf(project: ProjectConfig, ways: WaysToGitHub): Promise<Reach & Paging> {
  const program = project.remote?.credentials;
  if (program === undefined) {
    throw new Error(`The project ${project.id} names no program that hands over the secret of github.com.`);
  }
  const { machine, credentialTimeoutMs, ...rest } = ways;
  const token = await tokenFrom(program, { machine, timeoutMs: credentialTimeoutMs });
  return { ...rest, token };
}

/**
 * Whether an issue asks for work: it is open, it is no pull request, and it carries the label of
 * the project. GitHub is asked for such issues only, and its answer is not taken on trust.
 */
function asks(issue: Issue, label: string): boolean {
  const carried = issue.labels.some((each) => each.name.toLowerCase() === label.toLowerCase());
  return issue.state === "open" && issue.pull_request === undefined && carried;
}

/** What a label that starts like the ones of autonomy but names no tier holds a change at: nothing enters by itself. */
const MISSPELT_TIER: Tier = TierSchema.enum.T0;

/** Up to which tier an issue lets its change into the trunk by itself, and the labels it read wrong. */
type Autonomy = { readonly tier: Tier | undefined; readonly misspelt: readonly string[] };

/**
 * Up to which tier an issue lets its change into the trunk by itself: what a second label says,
 * beside the one that makes the issue a request, in letters of any case. A label that starts that
 * way but names no tier names T0, so that a slip of the owner lets in less and never more, and it is
 * handed back as GitHub gave it, to be told. An issue with no such label names none: the policy
 * says it then. When several name a tier the lowest holds, which the tiers are listed from: of two
 * words, the one that lets in less.
 */
function autonomyOf(issue: Issue): Autonomy {
  const named: Tier[] = [];
  const misspelt: string[] = [];
  for (const { name } of issue.labels) {
    const label = name.trim().toLowerCase();
    if (!label.startsWith(AUTONOMY_LABEL)) continue;
    const tier = TierSchema.safeParse(label.slice(AUTONOMY_LABEL.length).trim().toUpperCase());
    if (!tier.success) misspelt.push(name);
    named.push(tier.success ? tier.data : MISSPELT_TIER);
  }
  return { tier: TierSchema.options.find((tier) => named.includes(tier)), misspelt };
}

/** What is told of an issue that would be a request, when it is read wrong. */
function wrongWith(repository: string, issue: Issue, misspelt: readonly string[]): string[] {
  const where = `The issue ${issue.number} of ${repository}`;
  if (issue.title.trim() === "") return [`${where} was skipped: its title is empty.`];
  return misspelt.map(
    (label) =>
      `${where} carries the label \`${label}\`, which names no tier, and is held at ${MISSPELT_TIER}: nothing of its change enters the trunk by itself.`,
  );
}

/**
 * Where an issue is seen: the address of its page as GitHub gave it, and its number. An answer
 * that names no page says nothing of where, and the issue is a request all the same.
 */
function pageOf(issue: Issue): WaitingRequest["askedIn"] {
  return issue.html_url ? { address: issue.html_url, number: issue.number } : undefined;
}

/** Writes a comment in an issue, unless a comment with its mark is there already. */
async function say(reach: Reach & Paging, place: string, mark: string, text: string): Promise<void> {
  const comments = await listOf(reach, `${place}/comments`, {}, CommentsSchema);
  if (comments.some((comment) => comment.body?.includes(mark))) return;
  await callWithoutReadingAnswer(
    reach,
    "POST",
    `${place}/comments`,
    JSON.stringify({ body: `${text}\n\n${mark}` }),
  );
}

/**
 * The issues of a repository of GitHub, as the place where work is asked of a project and as one
 * more place where the end of a stream is told. The state of the work is never read from an issue:
 * the label and who opened it say whether it is a request, and nothing else there says anything.
 *
 * boros writes in an issue only what it can tell twice without saying it twice: each comment
 * carries a mark and is not written where its mark is, and closing an issue that is closed changes
 * nothing.
 */
export class GitHubIssues implements Inbox, Notifier {
  private readonly ways: WaysToGitHub;
  private readonly troubles: Troubles | undefined;
  private readonly told = new Set<string>();

  constructor({ troubles, ...ways }: GitHubIssuesOptions = {}) {
    this.ways = chooseWaysToGitHub(ways);
    this.troubles = troubles;
  }

  async waiting(project: ProjectConfig): Promise<WaitingRequest[]> {
    const asked = project.issues;
    if (asked === undefined) return [];
    const { repository, label } = asked;
    const reach = await reachIssuesOf(project, this.ways);
    // The newest first, so that a list too long to read whole leaves out what was read before.
    const filters = { state: "open", labels: label, sort: "created", direction: "desc" };
    const listed = await listOf(reach, `/repos/${repository}/issues`, filters, IssuesSchema);
    const mayAsk = new Map(asked.authors.map((login) => [login.toLowerCase(), login]));
    const requests = new Map<number, WaitingRequest>();
    // By number, so that an issue that two pages list is told once.
    const wrong = new Map<number, string[]>();
    for (const issue of listed) {
      const by = mayAsk.get(issue.user?.login.toLowerCase() ?? "");
      if (by === undefined || !asks(issue, label)) continue;
      const autonomy = autonomyOf(issue);
      wrong.set(issue.number, wrongWith(repository, issue, autonomy.misspelt));
      if (issue.title.trim() === "") continue;
      requests.set(issue.number, {
        stream: streamOf(issue.number),
        command: commandOf(repository, issue.number),
        number: issue.number,
        by: ActorIdSchema.parse(by),
        title: issue.title,
        body: visibleTextOf(issue.body ?? ""),
        autonomy: autonomy.tier,
        askedIn: pageOf(issue),
      });
    }
    const subject = subjectThatMayWorkAgain(`the issues of the project ${project.id}`);
    this.troubles?.tell(subject, [...wrong.values()].flat());
    return [...requests.entries()].sort(([one], [other]) => one - other).map(([, request]) => request);
  }

  async acknowledge(project: ProjectConfig, request: WaitingRequest): Promise<void> {
    await this.sayOnce(project, request, TAKEN_MARK, takenComment(request.stream, request.autonomy));
  }

  async tellTooLong(project: ProjectConfig, request: WaitingRequest, chars: number): Promise<void> {
    await this.sayOnce(project, request, TOO_LONG_MARK, writeTooLongComment(chars));
  }

  private async sayOnce(
    project: ProjectConfig,
    { stream }: WaitingRequest,
    mark: string,
    text: string,
  ): Promise<void> {
    const asked = project.issues;
    const issue = issueOf(stream);
    if (asked === undefined || issue === undefined) return;
    const place = `/repos/${asked.repository}/issues/${issue}`;
    const comment = `${place} ${mark}`;
    if (this.told.has(comment)) return;
    await say(await reachIssuesOf(project, this.ways), place, mark, text);
    this.told.add(comment);
  }

  /**
   * Says in an issue how its stream ended, and closes the issue when the work is in the trunk. A
   * stream is the one of an issue when the command that opened it is the command of that issue:
   * one that only has the name of an issue is told nowhere. When the secret cannot be had, or GitHub
   * refuses the comment or the closing, the error names the issue, which is left unanswered if no
   * try gets through.
   */
  async announce(project: ProjectConfig, notice: Notice | NoticeOfNoStream): Promise<void> {
    if ("kind" in notice) return;
    const asked = project.issues;
    const issue = issueOf(notice.stream);
    if (asked === undefined || issue === undefined) return;
    if (notice.openedBy !== commandOf(asked.repository, issue)) return;
    const place = `/repos/${asked.repository}/issues/${issue}`;
    try {
      const reach = await reachIssuesOf(project, this.ways);
      await say(reach, place, markOf(notice), overComment(notice));
      if (notice.ending !== "merged") return;
      await callWithoutReadingAnswer(
        reach,
        "PATCH",
        place,
        JSON.stringify({ state: "closed", state_reason: "completed" }),
      );
    } catch (error) {
      throw new Error(`The issue ${issue} of ${asked.repository} was not answered: ${saidBy(error)}`);
    }
  }
}
