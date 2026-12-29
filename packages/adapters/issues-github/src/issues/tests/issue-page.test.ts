import { afterEach, describe, expect, it } from "vitest";
import { REPOSITORY, stages } from "../../testing/shop.ts";
import { GitHubIssues } from "../github-issues.ts";

const stage = stages();
afterEach(() => stage.close());

describe("where an issue that waits for a project is seen", () => {
  it("is the address of its page as GitHub answers it, with its number", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { title: "Sell books" });
    github.open(REPOSITORY, { title: "Sell maps" });
    const waiting = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(waiting.map((request) => request.askedIn)).toStrictEqual([
      { address: `https://github.com/${REPOSITORY}/issues/1`, number: 1 },
      { address: `https://github.com/${REPOSITORY}/issues/2`, number: 2 },
    ]);
  });

  it("is handed on word for word, never made here, and is nothing when GitHub names no page", async () => {
    const { github, project } = await stage.open();
    const issue = { state: "open", title: "Sell books", user: { login: "ana" }, labels: [{ name: "boros" }] };
    github.answer = () => ({
      status: 200,
      body: [
        { ...issue, number: 7, html_url: "https://github.example/acme/shop/issues/7?from=the-list" },
        { ...issue, number: 8 },
        { ...issue, number: 9, html_url: null },
        { ...issue, number: 10, html_url: "" },
      ],
    });
    const waiting = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(waiting.map(({ stream, askedIn }) => ({ stream, askedIn }))).toStrictEqual([
      {
        stream: "issue-7",
        askedIn: { address: "https://github.example/acme/shop/issues/7?from=the-list", number: 7 },
      },
      { stream: "issue-8", askedIn: undefined },
      { stream: "issue-9", askedIn: undefined },
      { stream: "issue-10", askedIn: undefined },
    ]);
  });
});
