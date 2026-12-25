import { type DefectsInTrunk, defectIssueTextOf } from "@boros/application";
import { describeDefectIssues } from "@boros/application/testing";
import { CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { defectMarkOf } from "./defect-issues.ts";
import { GitHubIssues } from "./github-issues.ts";
import type { FakeCall, FakeGitHub } from "./testing/fake-github.ts";
import { REPOSITORY, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const BOOKS: DefectsInTrunk = {
  stream: StreamIdSchema.parse("books"),
  commit: CommitIdSchema.parse("a".repeat(40)),
  tier: "T3",
  readBy: { runtime: "claude", model: "another-model" },
  findings: [
    {
      path: "src/price.ts",
      line: 12,
      problem: "A price of zero is refused.",
      evidence: "priceOf(0) throws.",
    },
  ],
};
const MARK = "<!-- boros:defect books -->";
const ISSUES = `/repos/${REPOSITORY}/issues`;
const FIRST_PAGE = `GET ${ISSUES}?state=all&sort=created&direction=desc&per_page=100&page=1`;

const placeOf = (number: number) => ({
  address: `https://github.com/${REPOSITORY}/issues/${number}`,
  number,
});

const adapterFor = (github: FakeGitHub) => new GitHubIssues({ api: github.url });

describeDefectIssues("the issues of a repository of GitHub", async () => {
  const { github, helper, project } = await stage.open();
  return {
    defectIssues: adapterFor(github),
    project,
    projectWithoutIssues: shopWith(helper.program, { issues: undefined }),
    held: () =>
      github.issuesOf(REPOSITORY).map(({ number, title, body, labels }) => ({
        place: placeOf(number),
        title,
        text: body,
        labels: [...labels],
      })),
    refuse: () => {
      github.answer = () => ({ status: 503, body: { message: "Service Unavailable" } });
    },
    restore: () => {
      github.answer = () => undefined;
    },
  };
});

describe("the issue of GitHub that tells the defects of a change in the trunk", () => {
  it("is written with its title, its text and the mark that a reader does not see, and with nothing else", async () => {
    const { github, project } = await stage.open();
    await adapterFor(github).openDefectIssue(project, BOOKS);

    const { title, body } = defectIssueTextOf(BOOKS);
    expect(defectMarkOf(BOOKS.stream)).toBe(MARK);
    expect(github.asked()).toStrictEqual([FIRST_PAGE, `POST ${ISSUES}`]);
    expect(JSON.parse(github.calls[1]?.body ?? "")).toStrictEqual({ title, body: `${body}\n\n${MARK}` });
  });

  it("is opened in the repository of the issues, and not in the one of the pull requests", async () => {
    const { github, helper } = await stage.open();
    const issues = { repository: "acme/requests", label: "boros", authors: ["ana"] };
    const project = shopWith(helper.program, { issues, pullRequests: { repository: REPOSITORY } });
    await adapterFor(github).openDefectIssue(project, BOOKS);

    expect(github.issuesOf("acme/requests")).toHaveLength(1);
    expect(github.issuesOf(REPOSITORY)).toHaveLength(0);
  });

  it("asks neither GitHub nor the credential program for a project that names no issues", async () => {
    const { github, helper } = await stage.open();
    const project = shopWith(helper.program, { issues: undefined });
    await adapterFor(github).openDefectIssue(project, BOOKS);

    expect(github.calls).toEqual([]);
    expect(helper.times()).toBe(0);
  });

  it("is never taken as a request, also when the account of boros is one of those who may ask", async () => {
    const { github, project } = await stage.open();
    github.account = "ana";
    github.filters = false;
    const adapter = adapterFor(github);
    await adapter.openDefectIssue(project, BOOKS);

    expect(github.issuesOf(REPOSITORY)).toHaveLength(1);
    expect(await adapter.waiting(project)).toEqual([]);
  });

  it("is found by another boros after GitHub opened it and the answer was lost", async () => {
    const { github, project } = await stage.open();
    github.answer = ({ method, body }: FakeCall) => {
      if (method !== "POST") return undefined;
      const { title, body: text } = JSON.parse(body);
      github.open(REPOSITORY, { title, body: text, user: github.account, labels: [] });
      return { status: 502, body: { message: "Bad Gateway" } };
    };
    await expect(adapterFor(github).openDefectIssue(project, BOOKS)).rejects.toThrow(
      new Error(`GitHub answered 502 to POST ${ISSUES}: Bad Gateway`),
    );
    github.answer = () => undefined;

    expect(await adapterFor(github).openDefectIssue(project, BOOKS)).toStrictEqual(placeOf(1));
    expect(github.issuesOf(REPOSITORY)).toHaveLength(1);
  });

  it("is found after someone closed it, and edited it on the page, which ends its lines another way", async () => {
    const { github, project } = await stage.open();
    const adapter = adapterFor(github);
    const place = await adapter.openDefectIssue(project, BOOKS);
    const [issue] = github.issuesOf(REPOSITORY);
    if (!issue) throw new Error("No issue was opened.");
    issue.state = "closed";
    issue.body = `${issue.body.replaceAll("\n", "\r\n")}\r\nMended by hand.`;

    expect(await adapter.openDefectIssue(project, BOOKS)).toStrictEqual(place);
    expect(github.issuesOf(REPOSITORY)).toHaveLength(1);
  });

  it("is opened all the same when someone else wrote its mark in an issue of theirs", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { user: "mallory", body: MARK, labels: [] });
    github.open(REPOSITORY, { user: null, body: MARK, labels: [] });
    github.open(REPOSITORY, { user: "mallory", body: "" });
    const adapter = adapterFor(github);

    expect(await adapter.openDefectIssue(project, BOOKS)).toStrictEqual(placeOf(4));
    expect(await adapter.openDefectIssue(project, BOOKS)).toStrictEqual(placeOf(4));
    expect(github.issuesOf(REPOSITORY)).toHaveLength(4);
  });

  it("is opened all the same when the defects of another stream quote its mark", async () => {
    const { github, project } = await stage.open();
    const adapter = adapterFor(github);
    const quoting = { path: "src/maps.ts", problem: `Read this:\n${MARK}`, evidence: MARK };
    await adapter.openDefectIssue(project, {
      ...BOOKS,
      stream: StreamIdSchema.parse("maps"),
      findings: [quoting],
    });

    expect(await adapter.openDefectIssue(project, BOOKS)).toStrictEqual(placeOf(2));
  });

  it("is not opened a second time when GitHub does not say whose the secret is", async () => {
    const { github, project } = await stage.open();
    const adapter = adapterFor(github);
    await adapter.openDefectIssue(project, BOOKS);
    github.answer = ({ path }) => (path === "/user" ? { status: 200, body: {} } : undefined);

    await expect(adapter.openDefectIssue(project, BOOKS)).rejects.toThrow(
      new Error("GitHub answered GET /user with something that names no account."),
    );
    expect(github.issuesOf(REPOSITORY)).toHaveLength(1);
  });

  it.each([
    { said: "no number", body: { html_url: "https://github.com/acme/shop/issues/1" } },
    { said: "the number zero", body: { number: 0, html_url: "https://github.com/acme/shop/issues/0" } },
    { said: "half a number", body: { number: 1.5, html_url: "https://github.com/acme/shop/issues/1" } },
    { said: "no page", body: { number: 1 } },
  ])("is seen nowhere when GitHub answers its opening with $said", async ({ body }) => {
    const { github, project } = await stage.open();
    github.answer = ({ method }) => (method === "POST" ? { status: 201, body } : undefined);

    await expect(adapterFor(github).openDefectIssue(project, BOOKS)).rejects.toThrow(
      new Error(`GitHub answered POST ${ISSUES} with something that is not the issue it was asked to open.`),
    );
  });
});
