import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { isFrozenAdr } from "./adr";
import { identifiersOfDiff, identifiersOfText } from "./identifiers";
import { changedIdentifiers, docReferences, MAX_DOCS_PER_IDENTIFIER } from "./references";

const FIXTURE = join(import.meta.dirname, "../../test/fixtures/docscope");
const PATTERNS = ["**/*.md", "docs/**"];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** The fixture repository, committed on main, with the lessons file the heart maintains. */
function repo(): string {
  const root = tempDir("docscope");
  cpSync(FIXTURE, root, { recursive: true });
  write(root, ".claude/rules/lessons.md", "- Keep retryLimit low\n");
  write(root, ".claude/rules/lessons/jobs.md", "---\npaths:\n  - src/**\n---\n\n- Keep retryLimit lower\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  git(root, "checkout", "-qb", "card");
  return root;
}

describe("the identifiers a change touches", () => {
  it("reads the names a card writes as code or in camelCase, not its prose", () => {
    expect(
      identifiersOfText("Raise `jobs.retryLimit` and `--dry-run` for read-only runs in queueName."),
    ).toEqual(["jobs.retryLimit", "retryLimit", "--dry-run", "queueName"]);
    expect(identifiersOfText("A follow-up card, e.g. for `lessons.md` or `done`.")).toEqual([]);
  });

  it("finds a changed setting with its key path", async () => {
    const root = repo();
    write(root, "config/settings.yaml", "jobs:\n  retryLimit: 5\n  queueName: default\n");
    expect(await changedIdentifiers(root, "main")).toEqual(["retryLimit", "jobs.retryLimit"]);
  });

  it("finds declared, renamed and new names in code, and skips tests and docs", () => {
    const file = (path: string, ...lines: string[]) =>
      [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", ...lines].join(
        "\n",
      );
    const diff = [
      file(
        "src/jobs.ts",
        "-export function retryJob(id: string) {",
        '+  send("job_retried", process.env.JOB_RETRY_DELAY);',
        "   unchangedCall();",
      ),
      file("src/jobs.test.ts", "+export function testHelper() {"),
      file("docs/guide.md", "+const docExample = 1;"),
    ].join("\n");
    expect(identifiersOfDiff(diff)).toEqual(["retryJob", "job_retried", "JOB_RETRY_DELAY"]);
  });
});

describe("the docs that mention them", () => {
  it("finds the docs naming an identifier, never a lesson file or a changelog", async () => {
    const found = await docReferences(repo(), "main", ["retryLimit"], PATTERNS);
    expect(found.docs).toEqual([{ path: "docs/guide.md", identifiers: ["retryLimit"] }]);
  });

  it("sets accepted ADRs apart from the docs to update", async () => {
    const found = await docReferences(repo(), "main", ["retryLimit", "jobs.retryLimit"], PATTERNS);
    expect(found.frozenAdrs.map((d) => d.path)).toEqual(["docs/adr/0001-retry-three-times.md"]);
    expect(found.docs.map((d) => d.path)).toEqual(["docs/guide.md"]);
  });

  it("finds a doc that still names what the change removed, and a new doc not yet committed", async () => {
    const root = repo();
    write(root, "docs/guide.md", "# Guide\n\nSee `maxAttempts`.\n");
    write(root, "docs/new.md", "`maxAttempts` replaces it.\n");
    const found = await docReferences(root, "main", ["retryLimit", "maxAttempts"], PATTERNS);
    expect(found.docs.map((d) => d.path)).toEqual(["docs/guide.md", "docs/new.md"]);
  });

  it("ignores an identifier so common that it says nothing", async () => {
    const root = repo();
    for (let i = 0; i <= MAX_DOCS_PER_IDENTIFIER; i++) write(root, `docs/n${i}.md`, "retryLimit\n");
    expect((await docReferences(root, "main", ["retryLimit"], PATTERNS)).docs).toEqual([]);
  });

  it("tells an accepted or superseded ADR from a proposed one", () => {
    expect(isFrozenAdr("# 1\n\n- Status: accepted\n")).toBe(true);
    expect(isFrozenAdr("# 1\n\n## Status\n\nSuperseded by 0002\n")).toBe(true);
    expect(isFrozenAdr("# 1\n\n- Status: proposed | accepted | superseded by NNNN\n")).toBe(false);
    expect(isFrozenAdr("# 1\n\nNo status.\n")).toBe(false);
  });
});
