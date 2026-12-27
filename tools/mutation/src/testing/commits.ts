import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const GIT_ENVIRONMENT_OF_TESTS = {
  PATH: process.env["PATH"] ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@localhost",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@localhost",
};

function askGitOfTests(root: string, ...args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, env: GIT_ENVIRONMENT_OF_TESTS, encoding: "utf8" });
}

export function commitProjectOfTest(root: string): string {
  if (!existsSync(join(root, ".git"))) askGitOfTests(root, "init", "--quiet", "--initial-branch=main");
  askGitOfTests(root, "add", "--all");
  askGitOfTests(root, "commit", "--quiet", "--allow-empty", "--message", "a commit of the project");
  return askGitOfTests(root, "rev-parse", "HEAD").trim();
}
