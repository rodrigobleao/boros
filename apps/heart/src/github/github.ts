import type { Card, CardStatus } from "@boros/shared";
import { execa } from "execa";
import { Octokit } from "octokit";
import { cardToIssue, issueToCard, labelsFor } from "./cards";

const LABEL_COLORS: Record<string, string> = {
  status: "2DD4BF",
  type: "1D76DB",
  risk: "D93F0B",
  version: "BFD4F2",
  priority: "B60205",
  backlog: "C5DEF5",
};

/**
 * Every GitHub operation goes through the heart, never through an agent: agents hold no GitHub credentials
 * (decision 35). The token is the one the GitHub CLI already has (`gh auth token`).
 */
export class GitHub {
  private constructor(readonly octokit: Octokit) {}

  static async fromGhCli(): Promise<GitHub> {
    const { stdout } = await execa("gh", ["auth", "token"]);
    return new GitHub(new Octokit({ auth: stdout.trim() }));
  }

  static withToken(token: string): GitHub {
    return new GitHub(new Octokit({ auth: token }));
  }

  private split(fullName: string): { owner: string; repo: string } {
    const [owner, repo] = fullName.split("/");
    if (!owner || !repo) throw new Error(`invalid repo: ${fullName}`);
    return { owner, repo };
  }

  async viewer(): Promise<string> {
    const { data } = await this.octokit.rest.users.getAuthenticated();
    return data.login;
  }

  async createPrivateRepo(name: string, description: string): Promise<string> {
    const { data } = await this.octokit.rest.repos.createForAuthenticatedUser({
      name,
      description,
      private: true,
      auto_init: true,
    });
    return data.full_name;
  }

  /** Where git clones a repository from. A method so that a test double can serve local repositories. */
  cloneUrl(fullName: string): string {
    return `https://github.com/${fullName}.git`;
  }

  async ensureLabel(fullName: string, name: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    try {
      await this.octokit.rest.issues.getLabel({ owner, repo, name });
    } catch {
      const color = LABEL_COLORS[name.split(":")[0] ?? ""] ?? "EDEDED";
      await this.octokit.rest.issues.createLabel({ owner, repo, name, color });
    }
  }

  async createCard(fullName: string, card: Card): Promise<{ number: number; url: string }> {
    const { owner, repo } = this.split(fullName);
    const issue = cardToIssue(card);
    for (const l of issue.labels) await this.ensureLabel(fullName, l);
    const { data } = await this.octokit.rest.issues.create({ owner, repo, ...issue });
    return { number: data.number, url: data.html_url };
  }

  async listCards(fullName: string): Promise<Card[]> {
    const { owner, repo } = this.split(fullName);
    const issues = await this.octokit.paginate(this.octokit.rest.issues.listForRepo, {
      owner,
      repo,
      state: "all",
      per_page: 100,
    });
    return issues
      .filter((i) => !i.pull_request)
      .map((i) => issueToCard(i))
      .filter((c): c is Card => c !== null);
  }

  async setStatus(fullName: string, card: Card, status: CardStatus): Promise<void> {
    if (!card.issue) return;
    const { owner, repo } = this.split(fullName);
    const labels = labelsFor({ ...card, status });
    for (const l of labels) await this.ensureLabel(fullName, l);
    await this.octokit.rest.issues.update({
      owner,
      repo,
      issue_number: card.issue.number,
      labels,
      state: status === "done" || status === "cancelled" ? "closed" : "open",
    });
  }

  async updateCard(fullName: string, card: Card): Promise<void> {
    if (!card.issue) throw new Error(`card ${card.id} has no issue`);
    const { owner, repo } = this.split(fullName);
    const issue = cardToIssue(card);
    for (const l of issue.labels) await this.ensureLabel(fullName, l);
    await this.octokit.rest.issues.update({ owner, repo, issue_number: card.issue.number, ...issue });
  }

  async comment(fullName: string, issueNumber: number, body: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body });
  }

  async openPullRequest(
    fullName: string,
    head: string,
    base: string,
    title: string,
    body: string,
  ): Promise<{ number: number; url: string }> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.pulls.create({ owner, repo, head, base, title, body });
    return { number: data.number, url: data.html_url };
  }

  /** Close every open pull request whose head branch matches, with a comment first. Returns their numbers. */
  async closePullRequests(
    fullName: string,
    matches: (branch: string) => boolean,
    comment: string,
  ): Promise<number[]> {
    const { owner, repo } = this.split(fullName);
    const open = await this.octokit.paginate(this.octokit.rest.pulls.list, {
      owner,
      repo,
      state: "open",
      per_page: 100,
    });
    const mine = open.filter((pr) => matches(pr.head.ref));
    for (const pr of mine) {
      await this.octokit.rest.issues.createComment({ owner, repo, issue_number: pr.number, body: comment });
      await this.octokit.rest.pulls.update({ owner, repo, pull_number: pr.number, state: "closed" });
    }
    return mine.map((pr) => pr.number);
  }

  /** Combined CI state of a PR head: success | pending | failure | none. */
  /** CI on a ref: `cancelled` when a check was cancelled and none failed (often no runner picked it up). */
  async checks(
    fullName: string,
    ref: string,
  ): Promise<"success" | "pending" | "failure" | "cancelled" | "none"> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.checks.listForRef({ owner, repo, ref });
    if (data.total_count === 0) return "none";
    if (data.check_runs.some((r) => r.conclusion === "failure" || r.conclusion === "timed_out"))
      return "failure";
    if (data.check_runs.some((r) => r.conclusion === "cancelled")) return "cancelled";
    if (data.check_runs.some((r) => r.status !== "completed")) return "pending";
    return "success";
  }

  /** Run again the workflow runs behind a ref's cancelled checks. */
  async rerunCancelled(fullName: string, ref: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.checks.listForRef({ owner, repo, ref });
    const suites = new Set(
      data.check_runs
        .filter((r) => r.conclusion === "cancelled")
        .flatMap((r) => (r.check_suite ? [r.check_suite.id] : [])),
    );
    for (const check_suite_id of suites) {
      const runs = await this.octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, check_suite_id });
      for (const run of runs.data.workflow_runs)
        if (run.conclusion === "cancelled")
          await this.octokit.rest.actions.reRunWorkflow({ owner, repo, run_id: run.id });
    }
  }

  async squashMerge(fullName: string, number: number, title: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.pulls.merge({
      owner,
      repo,
      pull_number: number,
      merge_method: "squash",
      commit_title: title,
    });
  }

  async createRelease(fullName: string, tag: string, notes: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.repos.createRelease({ owner, repo, tag_name: tag, name: tag, body: notes });
  }
}
