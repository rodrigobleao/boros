import { createHash } from "node:crypto";
import type { Octokit } from "octokit";
import { z } from "zod";
import type { Board, BoardField, GitHubIssues, IssuesVersion, IssueWrite, RawIssue } from "./port";

const LABEL_COLORS: Record<string, string> = {
  status: "2DD4BF",
  type: "1D76DB",
  risk: "D93F0B",
  version: "BFD4F2",
  priority: "B60205",
  backlog: "C5DEF5",
};

/** Single-select option colours GitHub accepts; boros does not rely on them. */
const OPTION_COLOR = "GRAY";

const FieldNode = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  options: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
});

const BoardNode = z.object({
  id: z.string(),
  title: z.string(),
  closed: z.boolean().optional(),
  fields: z.object({ nodes: z.array(FieldNode.nullable()) }),
});

const IssueNode = z.object({
  id: z.string(),
  databaseId: z.number(),
  number: z.number(),
  url: z.string(),
  title: z.string(),
  body: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  stateReason: z.string().nullable(),
  milestone: z.object({ title: z.string() }).nullable(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() }).nullable()) }).nullable(),
  blockedBy: z
    .object({
      nodes: z.array(
        z
          .object({
            number: z.number(),
            title: z.string(),
            repository: z.object({ nameWithOwner: z.string() }),
          })
          .nullable(),
      ),
    })
    .nullable(),
  projectItems: z
    .object({
      nodes: z.array(
        z
          .object({
            id: z.string(),
            project: z.object({ id: z.string() }),
            fieldValues: z.object({
              nodes: z.array(
                z
                  .object({
                    name: z.string().nullable().optional(),
                    field: z.object({ name: z.string().optional() }).nullable().optional(),
                  })
                  .nullable(),
              ),
            }),
          })
          .nullable(),
      ),
    })
    .nullable()
    .optional(),
});

const IssuesPage = z.object({
  repository: z.object({
    issues: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      nodes: z.array(IssueNode.nullable()),
    }),
  }),
});

function issuesQuery(withBoard: boolean): string {
  const board = withBoard
    ? `projectItems(first: 20) { nodes { id project { id } fieldValues(first: 30) { nodes {
         ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2SingleSelectField { name } } } } } } }`
    : "";
  return `query($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      issues(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id databaseId number url title body state stateReason
          milestone { title }
          labels(first: 50) { nodes { name } }
          blockedBy(first: 50) { nodes { number title repository { nameWithOwner } } }
          ${board}
        }
      }
    }
  }`;
}

const BOARD_FIELDS_QUERY = `fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }`;

function toField(node: z.infer<typeof FieldNode> | null): BoardField[] {
  return node?.id && node.name ? [{ id: node.id, name: node.name, options: node.options ?? [] }] : [];
}

function toBoard(node: z.infer<typeof BoardNode>): Board {
  return { id: node.id, title: node.title, fields: node.fields.nodes.flatMap(toField) };
}

const BoardItemsPage = z.object({
  node: z
    .object({
      updatedAt: z.string().optional(),
      items: z
        .object({
          totalCount: z.number(),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
          nodes: z.array(z.object({ id: z.string(), updatedAt: z.string() }).nullable()),
        })
        .optional(),
    })
    .nullable(),
});

type Headers = Record<string, string | number | undefined>;

/** The ETag and poll interval of a response; `etag` when the response repeats none (a 304 may omit it). */
function versionHeaders(
  headers: Headers,
  etag: string | null,
): { etag: string | null; pollSeconds: number | null } {
  const tag = headers.etag;
  const poll = Number(headers["x-poll-interval"]);
  return {
    etag: typeof tag === "string" && tag.length > 0 ? tag : etag,
    pollSeconds: Number.isFinite(poll) && poll > 0 ? poll : null,
  };
}

const NotModified = z.object({
  status: z.literal(304),
  response: z
    .object({ headers: z.record(z.string(), z.union([z.string(), z.number(), z.undefined()])) })
    .optional(),
});

/** Octokit rejects a 304: its headers when `e` is one, else null. */
function notModifiedHeaders(e: unknown): Headers | null {
  const parsed = NotModified.safeParse(e);
  if (!parsed.success) return null;
  return parsed.data.response?.headers ?? {};
}

/** The GitHub boundary of card storage, through Octokit (REST and GraphQL). Every response is validated. */
export class OctokitIssues implements GitHubIssues {
  constructor(private readonly octokit: Octokit) {}

  private split(fullName: string): { owner: string; repo: string } {
    const [owner, repo] = fullName.split("/");
    if (!owner || !repo) throw new Error(`invalid repo: ${fullName}`);
    return { owner, repo };
  }

  private async graphql<T>(schema: z.ZodType<T>, query: string, vars: Record<string, unknown>): Promise<T> {
    const data: unknown = await this.octokit.graphql(query, vars);
    const parsed = schema.safeParse(data);
    if (!parsed.success)
      throw new Error(`unexpected GitHub GraphQL response: ${parsed.error.message.slice(0, 300)}`);
    return parsed.data;
  }

  async scopes(): Promise<string[] | null> {
    const res = await this.octokit.request("GET /user");
    const header = res.headers["x-oauth-scopes"];
    if (typeof header !== "string") return null;
    return header
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  async listIssues(fullName: string, boardId: string | null): Promise<RawIssue[]> {
    const { owner, repo } = this.split(fullName);
    const out: RawIssue[] = [];
    let after: string | null = null;
    do {
      const page: z.infer<typeof IssuesPage> = await this.graphql(IssuesPage, issuesQuery(boardId !== null), {
        owner,
        name: repo,
        after,
      });
      for (const n of page.repository.issues.nodes) {
        if (!n) continue;
        const item = n.projectItems?.nodes.find((i) => i?.project.id === boardId) ?? null;
        const values: Record<string, string> = {};
        for (const v of item?.fieldValues.nodes ?? [])
          if (v?.name && v.field?.name) values[v.field.name] = v.name;
        out.push({
          nodeId: n.id,
          databaseId: n.databaseId,
          number: n.number,
          url: n.url,
          title: n.title,
          body: n.body,
          state: n.state === "OPEN" ? "open" : "closed",
          stateReason: n.stateReason ? n.stateReason.toLowerCase() : null,
          labels: (n.labels?.nodes ?? []).flatMap((l) => (l ? [l.name] : [])),
          milestone: n.milestone?.title ?? null,
          blockedBy: (n.blockedBy?.nodes ?? []).flatMap((b) =>
            b ? [{ repo: b.repository.nameWithOwner, number: b.number, title: b.title }] : [],
          ),
          boardItem: item ? { id: item.id, values } : null,
        });
      }
      const info = page.repository.issues.pageInfo;
      after = info.hasNextPage ? info.endCursor : null;
    } while (after);
    return out;
  }

  async issuesVersion(fullName: string, etag: string | null): Promise<IssuesVersion> {
    const { owner, repo } = this.split(fullName);
    try {
      // The most recently updated issue: its ETag changes whenever any issue (or pull request) of the repo does.
      const res = await this.octokit.request("GET /repos/{owner}/{repo}/issues", {
        owner,
        repo,
        state: "all",
        sort: "updated",
        direction: "desc",
        per_page: 1,
        headers: etag ? { "if-none-match": etag } : {},
      });
      return { changed: true, ...versionHeaders(res.headers, null) };
    } catch (e) {
      const notModified = notModifiedHeaders(e);
      if (!notModified) throw e;
      return { changed: false, ...versionHeaders(notModified, etag) };
    }
  }

  async cardsFingerprint(repos: string[], boardId: string | null): Promise<string> {
    const parts: unknown[] = [];
    for (const fullName of repos) {
      const { owner, repo } = this.split(fullName);
      const data = await this.graphql(
        z.object({ repository: z.object({ issues: z.object({ totalCount: z.number() }) }) }),
        "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issues { totalCount } } }",
        { owner, name: repo },
      );
      parts.push(data.repository.issues.totalCount);
    }
    let after: string | null = null;
    if (boardId !== null)
      do {
        const page: z.infer<typeof BoardItemsPage> = await this.graphql(
          BoardItemsPage,
          `query($board: ID!, $after: String) { node(id: $board) { ... on ProjectV2 { updatedAt
             items(first: 100, after: $after) { totalCount pageInfo { hasNextPage endCursor } nodes { id updatedAt } } } } }`,
          { board: boardId, after },
        );
        const items = page.node?.items;
        parts.push(page.node?.updatedAt ?? null, items?.totalCount ?? 0, ...(items?.nodes ?? []));
        after = items?.pageInfo.hasNextPage ? items.pageInfo.endCursor : null;
      } while (after);
    return createHash("sha1").update(JSON.stringify(parts)).digest("hex");
  }

  async createIssue(
    fullName: string,
    input: { title: string; body: string; labels: string[]; milestone: number | null; type: string | null },
  ): Promise<{ nodeId: string; databaseId: number; number: number; url: string }> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.issues.create({
      owner,
      repo,
      title: input.title,
      body: input.body,
      labels: input.labels,
      ...(input.milestone !== null ? { milestone: input.milestone } : {}),
      ...(input.type !== null ? { type: input.type } : {}),
    });
    return { nodeId: data.node_id, databaseId: Number(data.id), number: data.number, url: data.html_url };
  }

  async updateIssue(fullName: string, number: number, input: IssueWrite): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.issues.update({
      owner,
      repo,
      issue_number: number,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.labels !== undefined ? { labels: input.labels } : {}),
      ...(input.milestone !== undefined ? { milestone: input.milestone } : {}),
      ...(input.state !== undefined ? { state: input.state } : {}),
      ...(input.stateReason ? { state_reason: input.stateReason } : {}),
    });
  }

  async listLabels(fullName: string): Promise<string[]> {
    const { owner, repo } = this.split(fullName);
    const labels = await this.octokit.paginate(this.octokit.rest.issues.listLabelsForRepo, {
      owner,
      repo,
      per_page: 100,
    });
    return labels.map((l) => l.name);
  }

  async ensureLabel(fullName: string, name: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    const exists = await this.octokit.rest.issues.getLabel({ owner, repo, name }).then(
      () => true,
      (e: unknown) => {
        if (statusOf(e) === 404) return false;
        throw e;
      },
    );
    if (exists) return;
    const color = LABEL_COLORS[name.split(":")[0] ?? ""] ?? "EDEDED";
    await this.octokit.rest.issues.createLabel({ owner, repo, name, color });
  }

  async deleteLabel(fullName: string, name: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.issues.deleteLabel({ owner, repo, name });
  }

  async milestones(fullName: string): Promise<Array<{ number: number; title: string }>> {
    const { owner, repo } = this.split(fullName);
    const list = await this.octokit.paginate(this.octokit.rest.issues.listMilestones, {
      owner,
      repo,
      state: "all",
      per_page: 100,
    });
    return list.map((m) => ({ number: m.number, title: m.title }));
  }

  async createMilestone(fullName: string, title: string): Promise<number> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.issues.createMilestone({ owner, repo, title });
    return data.number;
  }

  async blockedBy(fullName: string, number: number): Promise<number[]> {
    const { owner, repo } = this.split(fullName);
    const list = await this.octokit.paginate(
      "GET /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by",
      {
        owner,
        repo,
        issue_number: number,
        per_page: 100,
      },
    );
    return list.map((i) => Number(i.id));
  }

  async addBlockedBy(fullName: string, number: number, blockerId: number): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by", {
      owner,
      repo,
      issue_number: number,
      issue_id: blockerId,
    });
  }

  async removeBlockedBy(fullName: string, number: number, blockerId: number): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.request(
      "DELETE /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by/{issue_id}",
      { owner, repo, issue_number: number, issue_id: blockerId },
    );
  }

  async issueTypes(owner: string): Promise<string[]> {
    const { data: user } = await this.octokit.rest.users.getByUsername({ username: owner });
    if (user.type !== "Organization") return [];
    // An organization without issue types answers 404.
    const res = await this.octokit.request("GET /orgs/{org}/issue-types", { org: owner }).then(
      (r) => r.data,
      (e: unknown) => {
        if (statusOf(e) === 404) return [];
        throw e;
      },
    );
    return z
      .array(z.object({ name: z.string() }).nullable())
      .parse(res)
      .flatMap((t) => (t ? [t.name] : []));
  }

  async findBoard(owner: string, title: string): Promise<Board | null> {
    const data = await this.graphql(
      z.object({
        repositoryOwner: z
          .object({ projectsV2: z.object({ nodes: z.array(BoardNode.nullable()) }).optional() })
          .nullable(),
      }),
      `query($owner: String!, $title: String!) {
        repositoryOwner(login: $owner) {
          ... on ProjectV2Owner { projectsV2(first: 50, query: $title) { nodes { id title closed ${BOARD_FIELDS_QUERY} } } }
        }
      }`,
      { owner, title },
    );
    const node = data.repositoryOwner?.projectsV2?.nodes.find((n) => n?.title === title && !n.closed);
    return node ? toBoard(node) : null;
  }

  async createBoard(owner: string, title: string): Promise<Board> {
    const who = await this.graphql(
      z.object({ repositoryOwner: z.object({ id: z.string() }).nullable() }),
      "query($owner: String!) { repositoryOwner(login: $owner) { id } }",
      { owner },
    );
    if (!who.repositoryOwner) throw new Error(`GitHub owner ${owner} not found`);
    // Projects (v2) are created private.
    const data = await this.graphql(
      z.object({ createProjectV2: z.object({ projectV2: BoardNode }) }),
      `mutation($ownerId: ID!, $title: String!) {
        createProjectV2(input: { ownerId: $ownerId, title: $title }) { projectV2 { id title closed ${BOARD_FIELDS_QUERY} } }
      }`,
      { ownerId: who.repositoryOwner.id, title },
    );
    return toBoard(data.createProjectV2.projectV2);
  }

  async createField(boardId: string, name: string, options: string[]): Promise<BoardField> {
    const data = await this.graphql(
      z.object({ createProjectV2Field: z.object({ projectV2Field: FieldNode }) }),
      `mutation($projectId: ID!, $name: String!, $options: [ProjectV2SingleSelectFieldOptionInput!]) {
        createProjectV2Field(input: { projectId: $projectId, dataType: SINGLE_SELECT, name: $name, singleSelectOptions: $options }) {
          projectV2Field { ... on ProjectV2SingleSelectField { id name options { id name } } }
        }
      }`,
      {
        projectId: boardId,
        name,
        options: options.map((o) => ({ name: o, color: OPTION_COLOR, description: "" })),
      },
    );
    const [field] = toField(data.createProjectV2Field.projectV2Field);
    if (!field) throw new Error(`GitHub did not create board field ${name}`);
    return field;
  }

  async setFieldOptions(_boardId: string, field: BoardField, options: string[]): Promise<BoardField> {
    const data = await this.graphql(
      z.object({ updateProjectV2Field: z.object({ projectV2Field: FieldNode }) }),
      `mutation($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) {
        updateProjectV2Field(input: { fieldId: $fieldId, singleSelectOptions: $options }) {
          projectV2Field { ... on ProjectV2SingleSelectField { id name options { id name } } }
        }
      }`,
      {
        fieldId: field.id,
        options: options.map((o) => ({ name: o, color: OPTION_COLOR, description: "" })),
      },
    );
    const [updated] = toField(data.updateProjectV2Field.projectV2Field);
    if (!updated) throw new Error(`GitHub did not update board field ${field.name}`);
    return updated;
  }

  async addToBoard(boardId: string, issueNodeId: string): Promise<string> {
    const data = await this.graphql(
      z.object({ addProjectV2ItemById: z.object({ item: z.object({ id: z.string() }) }) }),
      `mutation($projectId: ID!, $contentId: ID!) {
        addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) { item { id } }
      }`,
      { projectId: boardId, contentId: issueNodeId },
    );
    return data.addProjectV2ItemById.item.id;
  }

  async setFieldValue(boardId: string, itemId: string, fieldId: string, optionId: string): Promise<void> {
    await this.graphql(
      z.object({ updateProjectV2ItemFieldValue: z.unknown() }),
      `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
        updateProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: { singleSelectOptionId: $optionId } }) { clientMutationId }
      }`,
      { projectId: boardId, itemId, fieldId, optionId },
    );
  }

  async clearFieldValue(boardId: string, itemId: string, fieldId: string): Promise<void> {
    await this.graphql(
      z.object({ clearProjectV2ItemFieldValue: z.unknown() }),
      `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
        clearProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId }) { clientMutationId }
      }`,
      { projectId: boardId, itemId, fieldId },
    );
  }
}

function statusOf(e: unknown): number | undefined {
  if (typeof e === "object" && e !== null && "status" in e && typeof e.status === "number") return e.status;
  return undefined;
}
