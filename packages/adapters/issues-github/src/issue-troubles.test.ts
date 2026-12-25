import type { Troubles } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import { GitHubIssues } from "./github-issues.ts";
import { REPOSITORY, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

/** The subject under which the issues of the shop tell what is wrong with them. */
const ABOUT = "the issues of the project shop";

/** What is told of an issue of the shop that was skipped for its title. */
const blank = (issue: number) => `The issue ${issue} of ${REPOSITORY} was skipped: its title is empty.`;

/** Troubles that write down every telling, as it was told. */
function recording(): Troubles & { readonly told: [string, readonly string[]][] } {
  const told: [string, readonly string[]][] = [];
  return { told, tell: (about, wrong) => told.push([about, [...wrong]]), everyTellingKept: () => {} };
}

describe("the issues of a project that are read wrong", () => {
  it.each([
    ["someone who may not ask", { user: "mallory" }, []],
    ["an account that is gone", { user: null }, []],
    ["a pull request", { pullRequest: true }, []],
    ["an issue with an empty title", { title: "" }, [blank(1)]],
    ["an issue with a title of spaces", { title: "  " }, [blank(1)]],
  ])("are not requests, and only a title is told: %s", async (_what, parts, told) => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, parts);
    github.open(REPOSITORY, { title: "Sell maps" });
    const troubles = recording();
    const waiting = await new GitHubIssues({ api: github.url, troubles }).waiting(project);

    expect(waiting.map((request) => request.stream)).toEqual(["issue-2"]);
    expect(troubles.told).toEqual([[ABOUT, told]]);
  });

  it("tell nothing of an issue without the label or that is closed, also when GitHub lists it", async () => {
    const { github, project } = await stage.open();
    github.filters = false;
    github.open(REPOSITORY, { title: "", labels: ["bug"] });
    github.open(REPOSITORY, { title: "", state: "closed" });
    const troubles = recording();

    expect(await new GitHubIssues({ api: github.url, troubles }).waiting(project)).toEqual([]);
    expect(troubles.told).toEqual([[ABOUT, []]]);
  });

  it("tell an issue skipped for its title at every reading, and nothing once it has a title", async () => {
    const { github, project } = await stage.open();
    const untitled = github.open(REPOSITORY, { title: " " });
    github.open(REPOSITORY, { title: "", labels: ["boros", "autonomy:TI"] });
    const troubles = recording();
    const issues = new GitHubIssues({ api: github.url, troubles });
    await issues.waiting(project);
    await issues.waiting(project);
    untitled.title = "Sell books";
    const waiting = await issues.waiting(project);

    expect(troubles.told).toEqual([
      [ABOUT, [blank(2), blank(1)]],
      [ABOUT, [blank(2), blank(1)]],
      [ABOUT, [blank(2)]],
    ]);
    expect(waiting.map((request) => request.stream)).toEqual(["issue-1"]);
  });

  it("are answered the same whether or not there are troubles to tell them", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { labels: ["boros", "autonomy:TI"] });
    github.open(REPOSITORY, { title: "" });
    github.open(REPOSITORY, { labels: ["boros", "autonomy:T2"] });
    const told = await new GitHubIssues({ api: github.url, troubles: recording() }).waiting(project);
    const untold = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(untold).toEqual(told);
    expect(untold.map((request) => request.autonomy)).toEqual(["T0", "T2"]);
  });

  it("tell nothing when GitHub cannot list them", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { title: "" });
    github.answer = () => ({ status: 500, body: { message: "Away." } });
    const troubles = recording();

    await expect(new GitHubIssues({ api: github.url, troubles }).waiting(project)).rejects.toThrow(
      "GitHub answered 500",
    );
    expect(troubles.told).toEqual([]);
  });
});
