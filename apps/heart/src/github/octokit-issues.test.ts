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
