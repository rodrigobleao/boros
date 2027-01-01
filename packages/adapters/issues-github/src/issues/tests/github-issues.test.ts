import { describeInbox } from "@boros/application/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialProgram } from "../../testing/credentials.ts";
import type { FakeGitHub } from "../../testing/fake-github.ts";
import { saidBy, timedOut } from "../../testing/runtime.ts";
import { BLOG, REPOSITORY, shopWith, stages } from "../../testing/shop.ts";
import { GitHubIssues } from "../github-issues.ts";

const stage = stages();
afterEach(async () => {
  vi.unstubAllGlobals();
  await stage.close();
});

const ISSUES = `/repos/${REPOSITORY}/issues`;

/** What boros asks GitHub for: the open issues that carry the label, the newest first. */
const LIST = `GET ${ISSUES}?state=open&labels=boros&sort=created&direction=desc`;

const TAKEN = [
  "boros took this issue as the stream `issue-1`. It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later. How the work ends is said here.",
  "",
  "<!-- boros:taken -->",
].join("\n");

const countComments = (github: FakeGitHub, mark: string) =>
  github.issuesOf(REPOSITORY).flatMap(({ comments }) => comments.filter((text) => text.endsWith(mark)))
    .length;

const readLengthsToldTooLong = (github: FakeGitHub) =>
  github
    .issuesOf(REPOSITORY)
    .flatMap(({ comments }) => comments.filter((text) => text.endsWith("<!-- boros:too-long -->")))
    .map((text) => Number(/ have ([\d,]+) characters /.exec(text)?.[1]?.replaceAll(",", "")));

describeInbox("the issues of a repository of GitHub", async () => {
  const { github, project } = await stage.open();
  return {
    inbox: new GitHubIssues({ api: github.url }),
    project,
    elsewhere: BLOG,
    ask: (title, body) => {
      github.open(REPOSITORY, { title, body });
    },
    written: () => countComments(github, "<!-- boros:taken -->"),
    lengthsToldTooLong: () => readLengthsToldTooLong(github),
  };
});

describe("the issues that wait for a project", () => {
  it("are asked of GitHub as the open ones that carry the label, with the secret of the program", async () => {
    const { github, project, helper } = await stage.open();
    await new GitHubIssues({ api: github.url }).waiting(project);

    expect(github.asked()).toEqual([`${LIST}&per_page=100&page=1`]);
    expect(github.calls[0]?.headers.authorization).toBe(`Bearer ${github.token}`);
    expect(helper.seen().question).toBe("protocol=https\nhost=github.com\n\n");
  });

  it("are asked of GitHub itself when no other address is given", async () => {
    const { project } = await stage.open();
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (address: unknown) => {
      asked.push(String(address));
      return new Response("[]", { status: 200 });
    });
    await new GitHubIssues().waiting(project);

    expect(asked).toEqual([
      `https://api.github.com${ISSUES}?state=open&labels=boros&sort=created&direction=desc&per_page=100&page=1`,
    ]);
  });

  it("are each a request: a stream named after its number, a command of its own, who asked, the title and the text", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { title: "Sell books", body: "A model for a book." });
    github.open(REPOSITORY, { title: "Sell maps" });

    expect(await new GitHubIssues({ api: github.url }).waiting(project)).toEqual([
      {
        stream: "issue-1",
        number: 1,
        command: "issue-1-d21b2cdf12b74c75",
        by: "ana",
        title: "Sell books",
        body: "A model for a book.",
        askedIn: { address: `https://github.com/${REPOSITORY}/issues/1`, number: 1 },
      },
      {
        stream: "issue-2",
        number: 2,
        command: "issue-2-d21b2cdf12b74c75",
        by: "ana",
        title: "Sell maps",
        body: "",
        askedIn: { address: `https://github.com/${REPOSITORY}/issues/2`, number: 2 },
      },
    ]);
  });

  it.each([
    ["someone who may not ask", { user: "mallory" }],
    ["an account that is gone", { user: null }],
    ["a pull request", { pullRequest: true }],
    ["an issue with a title of spaces", { title: "  " }],
  ])("do not count %s, and nothing is written there", async (_what, parts) => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, parts);
    github.open(REPOSITORY, { title: "Sell maps" });
    const waiting = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(waiting.map((request) => request.stream)).toEqual(["issue-2"]);
    expect(github.calls.every((call) => call.method === "GET")).toBe(true);
    expect(github.issuesOf(REPOSITORY)[0]?.comments).toEqual([]);
  });

  it.each([
    ["an issue without the label", { labels: ["bug"] }],
    ["an issue with no label", { labels: [] }],
    ["an issue that is closed", { state: "closed" as const }],
  ])("do not count %s, also when GitHub lists it against what it was asked", async (_what, parts) => {
    const { github, project } = await stage.open();
    github.filters = false;
    github.open(REPOSITORY, parts);
    github.open(REPOSITORY, { title: "Sell maps", labels: ["bug", "boros"] });
    const waiting = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(waiting.map((request) => request.stream)).toEqual(["issue-2"]);
  });

  it("take the label and the names in any case, and name who asked as the project writes them", async () => {
    const { github, helper } = await stage.open();
    const project = shopWith(helper.program, {
      issues: { repository: REPOSITORY, label: "Boros", authors: ["rui", "Ana"] },
    });
    github.open(REPOSITORY, { user: "ANA", labels: ["BOROS"] });
    github.open(REPOSITORY, { user: "Rui", labels: ["boros"] });
    const waiting = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(waiting.map((request) => request.by)).toEqual(["Ana", "rui"]);
    expect(github.asked()[0]).toContain("labels=Boros");
  });

  it("come the oldest first, each one once, whatever GitHub answers", async () => {
    const { github, project } = await stage.open();
    const listed = (number: number) => ({
      number,
      state: "open",
      title: `Request ${number}`,
      body: null,
      user: { login: "ana" },
      labels: [{ name: "boros" }],
    });
    github.answer = (call) => {
      if (call.path.endsWith("page=1")) return { status: 200, body: [listed(3), listed(2)] };
      return { status: 200, body: [listed(2), listed(10), listed(1)] };
    };
    const waiting = await new GitHubIssues({ api: github.url, pageSize: 2, maxPages: 2 }).waiting(project);

    expect(waiting.map((request) => request.stream)).toEqual(["issue-1", "issue-2", "issue-3", "issue-10"]);
    expect(github.asked()).toEqual([`${LIST}&per_page=2&page=1`, `${LIST}&per_page=2&page=2`]);
  });

  it("are none, and nobody is asked anything, for a project that names no issues", async () => {
    const { github, helper } = await stage.open();
    const project = shopWith(helper.program, { issues: undefined });

    expect(await new GitHubIssues({ api: github.url }).waiting(project)).toEqual([]);
    expect(github.calls).toEqual([]);
    expect(helper.times()).toBe(0);
  });

  it("cannot be read for a project that names no program to hand over the secret", async () => {
    const { github, project } = await stage.open();
    const without = { ...project, remote: undefined };
    await expect(new GitHubIssues({ api: github.url }).waiting(without)).rejects.toThrow(
      new Error("The project shop names no program that hands over the secret of github.com."),
    );
    expect(github.calls).toEqual([]);
  });

  it("cannot be read with a secret that GitHub refuses, and the error says what GitHub said", async () => {
    const { github, project } = await stage.open();
    github.token = "another-secret";
    await expect(new GitHubIssues({ api: github.url }).waiting(project)).rejects.toThrow(
      new Error(`GitHub answered 401 to ${LIST}&per_page=100&page=1: Bad credentials`),
    );
  });

  it("cannot be read when the program hands over no secret in the time it has", async () => {
    const { github, helper, folder } = await stage.open();
    const slow = credentialProgram(`${folder}/slow`, "unused", "exec sleep 30");
    const issues = new GitHubIssues({ api: github.url, credentialTimeoutMs: 200 });

    await expect(issues.waiting(shopWith(slow.program))).rejects.toThrow(
      new Error(
        "The credential program of the project did not hand over the secret of github.com: it did not answer in time.",
      ),
    );
    expect(helper.times()).toBe(0);
    expect(github.calls).toEqual([]);
  });

  it("are given up when GitHub does not answer in the time it has", async () => {
    const { github, project } = await stage.open();
    github.answer = () => "silence";
    const issues = new GitHubIssues({ api: github.url, timeoutMs: 100 });
    expect(await saidBy(issues.waiting(project))).toBe(
      `GitHub gave no answer to ${LIST}&per_page=100&page=1: ${await timedOut()}`,
    );
  });

  it("are read with a secret that is asked of the program at every reading, and kept nowhere", async () => {
    const { github, project, helper } = await stage.open();
    const issues = new GitHubIssues({
      api: github.url,
      machine: { PATH: process.env["PATH"], HOME: "/home/x" },
    });
    await issues.waiting(project);
    await issues.waiting(project);

    expect(helper.times()).toBe(2);
    expect(helper.seen().home).toBe("/home/x");
  });
});

describe("an issue that boros took", () => {
  it("is told so in one comment that names the stream and carries the mark of boros", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY);
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.acknowledge(project, request);

    expect(github.issuesOf(REPOSITORY)[0]?.comments).toEqual([TAKEN]);
    expect(github.asked().slice(1)).toEqual([
      `GET ${ISSUES}/1/comments?per_page=100&page=1`,
      `POST ${ISSUES}/1/comments`,
    ]);
    expect(github.issuesOf(REPOSITORY)[0]?.state).toBe("open");
  });

  it("is not told twice by a boros that starts again: the mark is found, on whatever page of the comments", async () => {
    const { github, project } = await stage.open();
    const issue = github.open(REPOSITORY);
    issue.comments.push("Thanks.", "On it.", TAKEN);
    const issues = new GitHubIssues({ api: github.url, pageSize: 2 });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.acknowledge(project, request);

    expect(issue.comments).toHaveLength(3);
    expect(github.calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("is told when its comments are of other people and none carries the mark", async () => {
    const { github, project } = await stage.open();
    const issue = github.open(REPOSITORY);
    issue.comments.push("Thanks.", "boros:taken, they say.");
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.acknowledge(project, request);

    expect(issue.comments).toEqual(["Thanks.", "boros:taken, they say.", TAKEN]);
  });

  it("is not asked about again once boros knows that it was told", async () => {
    const { github, project, helper } = await stage.open();
    github.open(REPOSITORY);
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.acknowledge(project, request);
    const calls = github.calls.length;
    const times = helper.times();
    await issues.acknowledge(project, request);

    expect(github.calls).toHaveLength(calls);
    expect(helper.times()).toBe(times);
  });

  it("is told at the next try when GitHub refused the comment", async () => {
    const { github, project } = await stage.open();
    const issue = github.open(REPOSITORY);
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    github.answer = (call) =>
      call.method === "POST" ? { status: 500, body: { message: "Away." } } : undefined;
    await expect(issues.acknowledge(project, request)).rejects.toThrow(
      new Error(`GitHub answered 500 to POST ${ISSUES}/1/comments: Away.`),
    );
    github.answer = () => undefined;
    await issues.acknowledge(project, request);

    expect(issue.comments).toEqual([TAKEN]);
  });
});
