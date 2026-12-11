import { createHash } from "node:crypto";
import type { InvalidIssue } from "../github/native";

/** What the service needs from the heart: the kv table, a comment on an issue and a notification. */
export interface InvalidIssueDeps {
  kvGet(key: string): string | null;
  kvSet(key: string, value: string): void;
  comment(repo: string, number: number, body: string): Promise<void>;
  problem(title: string, body: string): void;
}

const KEY = "invalid-issue.";

/** The comment an issue gets: each failing field and its allowed values. */
export function invalidIssueComment(problems: string[]): string {
  return [
    "boros ignored this issue: it holds a card (a `boros-card` block or a spec line) that is not valid.",
    "",
    ...problems.map((p) => `- ${p}`),
    "",
    "Edit the issue to fix it and boros lists it as a card; it will not comment again for the same problems.",
  ].join("\n");
}

/**
 * Says once that an open issue is a card boros cannot read (FIX-227): one comment on the issue and one heart.problem,
 * kept across restarts by the hash of the problems. An edit that changes the problems says it again; one that makes
 * the issue valid lists the card and says nothing.
 */
export class InvalidIssues {
  private readonly saying = new Set<string>();

  constructor(private readonly d: InvalidIssueDeps) {}

  report(issue: InvalidIssue): void {
    const ref = `${issue.repo}#${issue.number}`;
    const key = `${KEY}${ref}`;
    const hash = createHash("sha256").update(issue.problems.join("\n")).digest("hex");
    if (this.saying.has(key) || this.d.kvGet(key) === hash) return;
    this.saying.add(key);
    void this.say(issue, ref, key, hash).finally(() => this.saying.delete(key));
  }

  private async say(issue: InvalidIssue, ref: string, key: string, hash: string): Promise<void> {
    // Recorded whatever happens: a comment that cannot be posted (a locked issue) must not be tried, and notified,
    // again on every listing.
    this.d.kvSet(key, hash);
    const list = issue.problems.join("; ");
    try {
      await this.d.comment(issue.repo, issue.number, invalidIssueComment(issue.problems));
    } catch (e) {
      this.d.problem(
        `Issue ${ref} is not a valid card, and boros could not comment on it`,
        `${issue.title}: ${list} (${e instanceof Error ? e.message : String(e)})`,
      );
      return;
    }
    this.d.problem(`Issue ${ref} is not a valid card`, `${issue.title}: ${list}`);
  }
}
