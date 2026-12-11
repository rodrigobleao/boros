import { GitHubBackend } from "../../src/core/backend";
import { FakeIssues } from "../../src/github/fake-issues";
import { GitHub } from "../../src/github/github";

/** A GitHub client whose card storage is the in-memory fake; comments are kept in `comments`. */
export function fakeGitHub(issues = new FakeIssues()): GitHub & { comments: string[] } {
  const comments: string[] = [];
  return Object.assign(Object.create(GitHub.prototype) as GitHub, {
    issues,
    comments,
    comment: async (repo: string, issue: number, body: string) => {
      comments.push(`${repo}#${issue}: ${body}`);
    },
  });
}

/** The GitHub port on the fake: one client for every call, as GitHubBackend keeps its state per client. */
export function fakeBackend(issues = new FakeIssues()): GitHubBackend {
  const gh = fakeGitHub(issues);
  return new GitHubBackend(async () => gh);
}
