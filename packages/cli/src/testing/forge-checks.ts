import { execFileSync } from "node:child_process";
import type { FakeAnswer, FakeCall } from "@boros/issues-github/testing";

const CHECK_RUNS_OF_COMMIT = /^\/repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/check-runs/;

function isCommitHeldAt(remote: string, commit: string): boolean {
  try {
    execFileSync("git", ["-C", remote, "cat-file", "-e", `${commit}^{commit}`], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

export function answerChecksOfCommitsHeldAt(
  remote: string,
  concludeCheckOf: (commit: string) => string,
): (call: FakeCall) => FakeAnswer | undefined {
  const runOfEachCommit = new Map<string, object>();
  return (call) => {
    const [, commit] = CHECK_RUNS_OF_COMMIT.exec(call.path) ?? [];
    if (commit === undefined) return undefined;
    if (!isCommitHeldAt(remote, commit)) {
      return { status: 422, body: { message: `No commit found for SHA: ${commit}` } };
    }
    const run = runOfEachCommit.get(commit) ?? {
      id: runOfEachCommit.size + 1,
      name: "verify",
      status: "completed",
      conclusion: concludeCheckOf(commit),
    };
    runOfEachCommit.set(commit, run);
    return { status: 200, body: { check_runs: [run] } };
  };
}
