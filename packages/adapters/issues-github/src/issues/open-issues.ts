import {
  type BlockOfIssue,
  type CommentOfIssue,
  type OpenIssue,
  type OpenIssues,
  type OpenIssuesListed,
  type ProjectConfig,
  START_OF_MARK_OF_BOROS,
} from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { z } from "zod";
import { MAX_PAGES_OF_COMMENTS } from "../constants.ts";
import { readPagesOfList } from "../shared/rest.ts";
import {
  chooseWaysToGitHub,
  type GitHubIssuesOptions,
  IssueSchema,
  reachIssuesOf,
  type WaysToGitHub,
} from "./github-issues.ts";
import { visibleTextOf } from "./visible.ts";

const WrittenInstantSchema = z.iso
  .datetime()
  .transform((written) => InstantSchema.parse(Date.parse(written)));

const ListedIssuesSchema = z.array(
  IssueSchema.extend({
    created_at: WrittenInstantSchema,
    updated_at: WrittenInstantSchema,
    issue_dependencies_summary: z.object({ total_blocked_by: z.number() }).nullish(),
  }),
);
type ListedIssue = z.infer<typeof ListedIssuesSchema>[number];

const BlocksSchema = z.array(
  z.object({
    number: IssueSchema.shape.number,
    state: z.enum(["open", "closed"]),
    state_reason: z.string().nullish(),
    repository_url: z.string(),
  }),
);
type BlockRead = z.infer<typeof BlocksSchema>[number];

const REPOSITORY_OF_ADDRESS = /[^/]+\/[^/]+$/;

const CLOSED_AS_NOT_PLANNED = "not_planned";

const WrittenCommentsSchema = z.array(
  z.object({
    body: z.string().nullish(),
    user: z.object({ login: z.string() }).nullable(),
    created_at: WrittenInstantSchema,
  }),
);

const OPEN_WITH_ANY_LABEL_OLDEST_FIRST = { state: "open", sort: "created", direction: "asc" };

function findLoginAmong(authors: readonly string[], user: ListedIssue["user"]): string | undefined {
  const login = user?.login;
  return authors.some((author) => author.toLowerCase() === login?.toLowerCase()) ? login : undefined;
}

function tellBlock(repository: string, block: BlockRead): BlockOfIssue {
  const { number, state, state_reason, repository_url } = block;
  const [itsRepository = repository_url] = REPOSITORY_OF_ADDRESS.exec(repository_url) ?? [];
  const isHere = itsRepository.toLowerCase() === repository.toLowerCase();
  const closed = state_reason === CLOSED_AS_NOT_PLANNED ? "closed_as_not_planned" : "closed";
  return {
    number,
    ...(isHere ? {} : { elsewhere: itsRepository }),
    status: state === "open" ? "open" : closed,
  };
}

function tellIssue(listed: ListedIssue): OpenIssue {
  const { number, title, body, labels, html_url, created_at, updated_at } = listed;
  const blocks = listed.issue_dependencies_summary;
  return {
    number,
    title,
    text: visibleTextOf(body ?? ""),
    labels: labels.map(({ name }) => name),
    page: html_url ?? undefined,
    openedAt: created_at,
    changedAt: updated_at,
    // why: a forge that does not count the blocks has not said that there is none; held by "are asked what blocks them when GitHub does not count the blocks"
    mayBeBlocked: blocks?.total_blocked_by !== 0,
  };
}

export class GitHubOpenIssues implements OpenIssues {
  private readonly ways: WaysToGitHub;

  constructor(ways: Omit<GitHubIssuesOptions, "troubles"> = {}) {
    this.ways = chooseWaysToGitHub(ways);
  }

  async listOpenIssues(project: ProjectConfig): Promise<OpenIssuesListed> {
    if (project.issues === undefined) return { issues: [], isWhole: true };
    const { repository, authors } = project.issues;
    const reach = await reachIssuesOf(project, this.ways);
    const place = `/repos/${repository}/issues`;
    const filters = OPEN_WITH_ANY_LABEL_OLDEST_FIRST;
    const { items, isWhole } = await readPagesOfList(reach, place, filters, ListedIssuesSchema);
    const issues = items
      .filter((issue) => issue.state === "open" && issue.pull_request === undefined)
      .filter((issue) => findLoginAmong(authors, issue.user) !== undefined)
      .map(tellIssue);
    // why: an issue closed between two pages moves the ones after it, and GitHub lists one of them twice; held by "are each listed once, also when two pages of GitHub hold the same one"
    const once = new Map(issues.map((issue) => [issue.number, issue]));
    return { issues: [...once.values()].sort((one, other) => one.number - other.number), isWhole };
  }

  async listBlocksOfIssue(project: ProjectConfig, issue: number): Promise<readonly BlockOfIssue[]> {
    if (project.issues === undefined) return [];
    const { repository } = project.issues;
    const reach = await reachIssuesOf(project, this.ways);
    const place = `/repos/${repository}/issues/${issue}/dependencies/blocked_by`;
    const { items, isWhole } = await readPagesOfList(reach, place, {}, BlocksSchema);
    if (!isWhole) throw new Error(`The issue ${issue} of ${repository} has more blocks than boros reads.`);
    return items.map((block) => tellBlock(repository, block));
  }

  async listCommentsOfIssue(project: ProjectConfig, issue: number): Promise<readonly CommentOfIssue[]> {
    if (project.issues === undefined) return [];
    const { repository, authors } = project.issues;
    const reach = await reachIssuesOf(project, { ...this.ways, maxPages: MAX_PAGES_OF_COMMENTS });
    const place = `/repos/${repository}/issues/${issue}/comments`;
    const { items: comments, isWhole } = await readPagesOfList(reach, place, {}, WrittenCommentsSchema);
    if (!isWhole) throw new Error(`The issue ${issue} of ${repository} has more comments than boros reads.`);
    return comments.flatMap(({ user, body, created_at: writtenAt }) => {
      const by = findLoginAmong(authors, user);
      const written = body ?? "";
      if (by === undefined || written.includes(START_OF_MARK_OF_BOROS)) return [];
      return [{ by, writtenAt, text: visibleTextOf(written) }];
    });
  }
}
