import { StreamIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { REPOSITORY, shopWith, stages } from "../../testing/shop.ts";
import { writeTooLongComment } from "../comments.ts";
import { GitHubIssues } from "../github-issues.ts";

const stage = stages();
afterEach(() => stage.close());

const TOO_LONG = `${writeTooLongComment(200_001)}\n\n<!-- boros:too-long -->`;

describe("an issue that is too long to be taken", () => {
  it("is told so in one comment, by this boros and by one that starts again and finds it longer, and is told when it was taken after all", async () => {
    const { github, project } = await stage.open();
    const issue = github.open(REPOSITORY);
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.tellTooLong(project, request, 200_001);
    const calls = github.calls.length;
    await issues.tellTooLong(project, request, 200_001);
    expect(github.calls).toHaveLength(calls);

    const startedAgain = new GitHubIssues({ api: github.url });
    await startedAgain.tellTooLong(project, request, 200_002);
    expect(issue.comments).toEqual([TOO_LONG]);
    expect(issue.state).toBe("open");
    await startedAgain.acknowledge(project, request);
    expect(issue.comments).toEqual([TOO_LONG, expect.stringContaining("boros took this issue")]);
  });
});

describe("the comments of boros in the issues", () => {
  it("are left alone when the project names no issues, or the stream is not named after an issue", async () => {
    const { github, project, helper } = await stage.open();
    github.open(REPOSITORY);
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    const asked = github.calls.length;
    const stream = StreamIdSchema.parse("books");

    await issues.acknowledge(shopWith(helper.program, { issues: undefined }), request);
    await issues.acknowledge(project, { ...request, stream });
    await issues.tellTooLong(shopWith(helper.program, { issues: undefined }), request, 200_001);
    await issues.tellTooLong(project, { ...request, stream }, 200_001);
    expect(github.calls).toHaveLength(asked);
  });
});
