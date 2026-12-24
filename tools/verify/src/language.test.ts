import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listMessagesOfCommitsOfHead } from "./git-commits.ts";
import { listPathsGitDoesNotIgnore } from "./git-paths.ts";
import { languageFindings } from "./language.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..");
const LINE_IN_PORTUGUESE = "Isso não funciona.\n";

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "docs/tour.md": `# Tour\n\n${LINE_IN_PORTUGUESE}`,
  "packages/kernel/src/ids.ts": "export const nomeDoArquivo = 1;\n",
  "packages/kernel/src/clean.ts": "export const nameOfFile = 1;\n",
  "pnpm-lock.yaml": LINE_IN_PORTUGUESE,
  "tools/verify/src/checks/one-language.ts": LINE_IN_PORTUGUESE,
  "tools/verify/src/checks/one-language.test.ts": LINE_IN_PORTUGUESE,
  "tools/verify/src/language.test.ts": LINE_IN_PORTUGUESE,
};

const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-language-"));
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
  writeFileSync(join(fixtureRoot, path), text);
}

describe("the language of a repository", () => {
  it("is refused in each file and each message of a commit that is not in English", () => {
    const commits = [
      { id: "aaa", message: "feat: a check\n" },
      { id: "bbb", message: "fix: agora sim\n" },
    ];

    const findings = languageFindings(
      { root: fixtureRoot, paths: Object.keys(TEXT_OF_EACH_FIXTURE_PATH) },
      commits,
    );

    expect(findings.map((finding) => `${finding.where}: ${finding.problem}`)).toEqual([
      "docs/tour.md:3: It holds words of another language: Isso, não.",
      "packages/kernel/src/ids.ts:1: It holds words of another language: Arquivo.",
      "the message of commit bbb: It holds words of another language: agora.",
    ]);
  });

  it("is not read in the list of words, its tests and the lock file of pnpm", () => {
    const paths = [
      "pnpm-lock.yaml",
      "tools/verify/src/checks/one-language.ts",
      "tools/verify/src/checks/one-language.test.ts",
      "tools/verify/src/language.test.ts",
    ];

    expect(
      languageFindings({ root: fixtureRoot, paths: [...paths, "packages/kernel/src/clean.ts"] }, []),
    ).toEqual([]);
    expect(languageFindings({ root: fixtureRoot, paths }, [])).toEqual([
      {
        rule: "boros/check-matched-nothing",
        where: "**",
        problem: "The check boros/one-language found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
    ]);
  });

  it("of this repository and of the messages of its commits is English", () => {
    const repository = { root: REPOSITORY_ROOT, paths: listPathsGitDoesNotIgnore(REPOSITORY_ROOT) };

    expect(languageFindings(repository, listMessagesOfCommitsOfHead(REPOSITORY_ROOT))).toEqual([]);
  });
});
