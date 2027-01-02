import { join } from "node:path";
import type { WaitingRequest } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import { credentialProgram } from "../../testing/credentials.ts";
import { type NoticeParts, noticeOf, REPOSITORY, type Stage, shopWith, stages } from "../../testing/shop.ts";
import { GitHubIssues } from "../github-issues.ts";

const stage = stages();
afterEach(() => stage.close());

const ISSUES = `/repos/${REPOSITORY}/issues`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const MERGED = [
  `The work of the stream \`issue-1\` is in the trunk, as the commit ${COMMIT}.`,
  "",
  "<!-- boros:merged effect-1 -->",
].join("\n");

const PARKED = [
  "The stream `issue-1` stopped before the trunk, and is parked: `attempts_exhausted`.",
  "",
  "Why: the work on one of its steps failed as many times as it may.",
  "",
  "This issue stays open. `boros resume issue-1` takes the stream up again.",
  "",
  "<!-- boros:parked effect-1 -->",
].join("\n");

/** An issue of ana that waits, the adapter that read it, and the request that the issue is. */
async function taken({ github, project }: Stage): Promise<{ issues: GitHubIssues; request: WaitingRequest }> {
  github.open(REPOSITORY);
  const issues = new GitHubIssues({ api: github.url });
  const [request] = await issues.waiting(project);
  if (!request) throw new Error("The issue does not wait.");
  github.calls.length = 0;
  return { issues, request };
}

/** The notice that the stream of the request is in the trunk, with what a test says otherwise. */
const merged = ({ stream, command }: WaitingRequest, more: Partial<NoticeParts> = {}) =>
  noticeOf({ stream, openedBy: command, ending: "merged", commit: COMMIT, ...more });

/** The notice that the stream of the request stopped at its gates. */
const parked = ({ stream, command }: WaitingRequest) =>
  noticeOf({
    stream,
    openedBy: command,
    ending: "parked",
    reason: "attempts_exhausted",
    detail: "The gate tests failed.",
  });

describe("the end of the stream of an issue", () => {
  it("is said in the issue with the commit, and the issue is closed as done, when the work is in the trunk", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    await issues.announce(opened.project, merged(request));

    const [issue] = opened.github.issuesOf(REPOSITORY);
    expect(issue?.comments).toEqual([MERGED]);
    expect(issue).toMatchObject({ state: "closed", stateReason: "completed" });
    expect(opened.github.asked()).toEqual([
      `GET ${ISSUES}/1/comments?per_page=100&page=1`,
      `POST ${ISSUES}/1/comments`,
      `PATCH ${ISSUES}/1`,
    ]);
    expect(opened.github.calls[2]?.body).toBe('{"state":"closed","state_reason":"completed"}');
  });

  it("is said in the issue with the reason and the words of boros for it, and the issue stays open, when the stream is parked", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    await issues.announce(opened.project, parked(request));

    const [issue] = opened.github.issuesOf(REPOSITORY);
    expect(issue?.comments).toEqual([PARKED]);
    expect(issue).toMatchObject({ state: "open", stateReason: null });
    expect(opened.github.asked()).toEqual([
      `GET ${ISSUES}/1/comments?per_page=100&page=1`,
      `POST ${ISSUES}/1/comments`,
    ]);
  });

  it("is said once however many times its notice is delivered, by this boros or by one that started again", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    await issues.announce(opened.project, merged(request));
    await issues.announce(opened.project, merged(request));
    await new GitHubIssues({ api: opened.github.url }).announce(opened.project, merged(request));

    const [issue] = opened.github.issuesOf(REPOSITORY);
    expect(issue?.comments).toEqual([MERGED]);
    expect(issue?.state).toBe("closed");
  });

  it("is said and closed in one call each when GitHub did both and its answers were cut", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    opened.github.cutsBodyOfAnswerTo = (call) => call.method !== "GET";
    await issues.announce(opened.project, merged(request));

    expect(opened.github.issuesOf(REPOSITORY)[0]).toMatchObject({ state: "closed", comments: [MERGED] });
    expect(opened.github.asked()).toEqual([
      `GET ${ISSUES}/1/comments?per_page=100&page=1`,
      `POST ${ISSUES}/1/comments`,
      `PATCH ${ISSUES}/1`,
    ]);
  });

  it("closes the issue when boros died after it wrote the comment and before it closed the issue", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    const [issue] = opened.github.issuesOf(REPOSITORY);
    issue?.comments.push(MERGED);
    await issues.announce(opened.project, merged(request));

    expect(issue?.comments).toEqual([MERGED]);
    expect(issue?.state).toBe("closed");
    expect(opened.github.asked()).toEqual([
      `GET ${ISSUES}/1/comments?per_page=100&page=1`,
      `PATCH ${ISSUES}/1`,
    ]);
  });

  it("is said each time, for a stream that stopped, was taken up again and ended again", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    await issues.announce(opened.project, parked(request));
    await issues.announce(opened.project, merged(request, { id: "effect-2" }));

    const [issue] = opened.github.issuesOf(REPOSITORY);
    expect(issue?.comments).toEqual([PARKED, MERGED.replace("effect-1", "effect-2")]);
    expect(issue?.state).toBe("closed");
  });

  it("fails, to be tried again, when GitHub refuses, and leaves nothing half said that the next try repeats", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    opened.github.answer = (call) => (call.method === "PATCH" ? { status: 503, body: {} } : undefined);
    await expect(issues.announce(opened.project, merged(request))).rejects.toThrow(
      new Error(`The issue 1 of ${REPOSITORY} was not answered: GitHub answered 503 to PATCH ${ISSUES}/1`),
    );
    opened.github.answer = () => undefined;
    await issues.announce(opened.project, merged(request));

    const [issue] = opened.github.issuesOf(REPOSITORY);
    expect(issue?.comments).toEqual([MERGED]);
    expect(issue?.state).toBe("closed");
  });

  it("fails with an error that names the issue and its repository when GitHub refuses the comment", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    opened.github.answer = (call) =>
      call.method === "POST" ? { status: 500, body: { message: "Away." } } : undefined;

    await expect(issues.announce(opened.project, parked(request))).rejects.toThrow(
      new Error(
        `The issue 1 of acme/shop was not answered: GitHub answered 500 to POST ${ISSUES}/1/comments: Away.`,
      ),
    );
    expect(opened.github.issuesOf(REPOSITORY)[0]).toMatchObject({ state: "open", comments: [] });
  });

  it("fails with an error that names the issue and its repository when the secret of GitHub cannot be had", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    const failing = shopWith(credentialProgram(join(opened.folder, "failing"), "unused", "exit 3").program);

    await expect(issues.announce(failing, parked(request))).rejects.toThrow(
      new Error(
        "The issue 1 of acme/shop was not answered: The credential program of the project did not hand over the secret of github.com: it failed, or took too long.",
      ),
    );
    expect(opened.github.calls).toEqual([]);
  });
});

describe("the end of a stream that no issue of the project opened", () => {
  it.each([
    ["was opened by another command, though it has the name of an issue", { openedBy: "plan-issue-1" }],
    ["names no command that opened it", { openedBy: undefined }],
    [
      "was opened by the issue of another repository that has the same number",
      { openedBy: "issue-1-0000000000000000" },
    ],
    ["is not named after an issue", { stream: "books" }],
  ])("is said nowhere, and nobody is asked anything, when the stream %s", async (_why, parts) => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    const asked = opened.helper.times();
    await issues.announce(opened.project, merged(request, parts));

    expect(opened.github.calls).toEqual([]);
    expect(opened.helper.times()).toBe(asked);
    expect(opened.github.issuesOf(REPOSITORY)[0]).toMatchObject({ state: "open", comments: [] });
  });

  it("is said nowhere for a project that names no issues", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    await issues.announce(shopWith(opened.helper.program, { issues: undefined }), merged(request));

    expect(opened.github.calls).toEqual([]);
  });

  it("is said nowhere when the project reads the issues of another repository than the one that opened the stream", async () => {
    const opened = await stage.open();
    const { issues, request } = await taken(opened);
    opened.github.open("acme/blog");
    const moved = shopWith(opened.helper.program, {
      issues: { repository: "acme/blog", label: "boros", authors: ["ana"] },
    });
    await issues.announce(moved, merged(request));

    expect(opened.github.calls).toEqual([]);
    expect(opened.github.issuesOf("acme/blog")[0]).toMatchObject({ state: "open", comments: [] });
  });
});
