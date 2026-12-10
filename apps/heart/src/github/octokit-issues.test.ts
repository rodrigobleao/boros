import type { Octokit } from "octokit";
import { describe, expect, it } from "vitest";
import { OctokitIssues } from "./octokit-issues";
import type { CardWrite } from "./port";

type Call = { query: string; vars: Record<string, unknown> };

/** An Octokit whose GraphQL endpoint answers with `answer`; REST requests are recorded. */
function client(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const rest: string[] = [];
  const octokit = {
    graphql: async (query: string, vars: Record<string, unknown>) => {
      calls.push({ query, vars });
      return answer({ query, vars });
    },
    request: async (route: string) => {
      rest.push(route);
      return { data: {}, headers: {} };
    },
  } as unknown as Octokit;
  return { issues: new OctokitIssues(octokit), calls, rest };
}

const graphqlError = (errors: Array<{ message: string; path?: string[] }>, data: unknown = null) =>
  Object.assign(new Error(errors[0]?.message), { errors, data });

const writes: CardWrite[] = [
  { kind: "field", boardId: "B", itemId: "I", fieldId: "F", optionId: "O" },
  { kind: "closedAs", issueId: "N1", reason: "not_planned" },
  { kind: "blockedBy", repo: "acme/web", number: 2, issueId: "N2", blockerId: "N1", blockerDatabaseId: 1 },
  { kind: "issue", issueId: "N2", body: "new", milestoneId: "M" },
];

describe("batched GitHub writes", () => {
  it("sends every write as one mutation request", async () => {
    const { issues, calls } = client(() => ({}));
    expect(await issues.writeBatch(writes)).toEqual([null, null, null, null]);
    expect(calls).toHaveLength(1);
    for (const name of [
      "updateProjectV2ItemFieldValue",
      "reopenIssue",
      "closeIssue",
      "addBlockedBy",
      "updateIssue",
    ])
      expect(calls[0]?.query).toContain(`${name}(input:`);
    expect(Object.values(calls[0]?.vars ?? {})).toContainEqual({ id: "N2", body: "new", milestoneId: "M" });
  });

  it("reports the error of the write that failed and none for the others", async () => {
    const { issues } = client(() => {
      throw graphqlError([{ message: "no such issue", path: ["m3"] }], { m0: {} });
    });
    expect(await issues.writeBatch(writes)).toEqual([null, null, "no such issue", null]);
  });

  it("rejects when the request itself fails", async () => {
    const { issues } = client(() => {
      throw graphqlError([{ message: "API rate limit exceeded" }]);
    });
    await expect(issues.writeBatch(writes)).rejects.toThrow("API rate limit exceeded");
  });

  it("links through REST when GitHub's schema has no dependency mutation", async () => {
    const { issues, calls, rest } = client(({ query }) => {
      if (query.includes("addBlockedBy"))
        throw graphqlError([{ message: "Field 'addBlockedBy' doesn't exist on type 'Mutation'" }]);
      return {};
    });
    expect(await issues.writeBatch(writes)).toEqual([null, null, null, null]);
    expect(calls).toHaveLength(2);
    expect(rest).toEqual(["POST /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by"]);
  });

  it("adds many issues to a board in one request, each with its item or its error", async () => {
    const { issues, calls } = client(() => {
      throw graphqlError([{ message: "not found", path: ["m1"] }], { m0: { item: { id: "X" } }, m1: null });
    });
    expect(await issues.addManyToBoard("B", ["N1", "N2"])).toEqual([{ itemId: "X" }, { error: "not found" }]);
    expect(calls).toHaveLength(1);
  });
});

const board = (url: string) => ({ id: "B", title: "boros: app", url, fields: [] });

/** An Octokit whose REST item listing answers with `items` (or throws it) and whose GraphQL answers with `data`. */
function boards(items: unknown, data: unknown = {}) {
  const calls: string[] = [];
  const octokit = {
    paginate: async (route: string, vars: Record<string, unknown>) => {
      calls.push(`${route} ${String(vars.owner)} ${String(vars.project_number)}`);
      if (items instanceof Error) throw items;
      return items;
    },
    graphql: async () => {
      calls.push("graphql");
      return data;
    },
  } as unknown as Octokit;
  return { issues: new OctokitIssues(octokit), calls };
}

const graphqlItems = {
  rateLimit: { cost: 1 },
  node: {
    items: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ id: "PVTI_1", updatedAt: "2026-12-01T00:00:00Z", content: { id: "I_1" } }],
    },
  },
};

describe("a board's items", () => {
  const items = [
    { node_id: "PVTI_1", updated_at: "t1", content_type: "Issue", content: { node_id: "I_1" } },
    { node_id: "PVTI_2", updated_at: "t2", content_type: "DraftIssue", content: {} },
  ];

  it("are read through REST, spending no GraphQL points", async () => {
    const { issues, calls } = boards(items);
    const { value, points } = await issues.metered(() =>
      issues.boardItems(board("https://github.com/users/acme/projects/3")),
    );
    expect(value).toEqual([
      { id: "PVTI_1", updatedAt: "t1", issue: "I_1" },
      { id: "PVTI_2", updatedAt: "t2", issue: null },
    ]);
    expect(points).toBe(0);
    expect(calls).toEqual(["GET /users/{owner}/projectsV2/{project_number}/items acme 3"]);
  });

  it("of an organization's board are read at the organization's address", async () => {
    const { issues, calls } = boards(items);
    await issues.boardItems(board("https://github.com/orgs/acme/projects/7"));
    expect(calls).toEqual(["GET /orgs/{owner}/projectsV2/{project_number}/items acme 7"]);
  });

  it("are read through GraphQL, and no longer through REST, once REST refuses them", async () => {
    const refused = Object.assign(new Error("Not Found"), { status: 404 });
    const { issues, calls } = boards(refused, graphqlItems);
    const at = board("https://github.com/users/acme/projects/3");
    const { value, points } = await issues.metered(() => issues.boardItems(at));
    await issues.boardItems(at);
    expect(value).toEqual([{ id: "PVTI_1", updatedAt: "2026-12-01T00:00:00Z", issue: "I_1" }]);
    expect(points).toBe(1);
    expect(calls.slice(1)).toEqual(["graphql", "graphql"]);
  });

  it("fail, rather than fall back, when REST does not answer", async () => {
    const down = Object.assign(new Error("Server Error"), { status: 502 });
    const { issues, calls } = boards(down, graphqlItems);
    await expect(issues.boardItems(board("https://github.com/users/acme/projects/3"))).rejects.toThrow(
      "Server Error",
    );
    expect(calls).toHaveLength(1);
  });
});

describe("what reads of cards cost", () => {
  it("counts every repository's issues in one query, and reports its points", async () => {
    const { issues, calls } = client(() => ({
      rateLimit: { cost: 1 },
      r0: { issues: { totalCount: 4 } },
      r1: { issues: { totalCount: 2 } },
    }));
    const { value, points } = await issues.metered(() => issues.issueCounts(["acme/web", "acme/api"]));
    expect(value).toEqual([4, 2]);
    expect(points).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it("asks only for the issues updated since the time given, with the repository's issue count", async () => {
    const { issues, calls } = client(() => ({
      repository: {
        all: { totalCount: 9 },
        issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      },
    }));
    expect(await issues.changedIssues("acme/web", "2026-12-01T00:00:00Z", null)).toEqual({
      issues: [],
      total: 9,
    });
    expect(calls[0]?.query).toContain("filterBy: { since: $since }");
    expect(calls[0]?.vars.since).toBe("2026-12-01T00:00:00Z");
  });

  it("leaves a deleted issue out of those read by node id", async () => {
    const { issues } = client(() => {
      throw graphqlError([{ message: "Could not resolve to a node with the global id of 'I_9'" }], {
        nodes: [null],
      });
    });
    expect(await issues.issuesByNodeId(["I_9"], null)).toEqual([]);
  });
});
