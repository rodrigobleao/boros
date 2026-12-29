import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { everyFileFindings } from "../every-file.ts";

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "packages/kernel/src/ids.test.ts": "// @ts-expect-error\nexport const one: number = 'one';\n",
  "packages/cli/src/main.mts": "export const two = 2;\n// biome-ignore lint: a reason\n",
  "tools/script.mjs": "#!/usr/bin/env node\n/* v8 ignore next */\n",
  "tools/old.js": "// eslint-disable\n",
  "packages/kernel/src/shared/clean.ts": "// a comment that turns nothing off\nexport const three = 3;\n",
  "docs/notes.md": "// @ts-ignore is what a document may name\n",
  "docs/release-1.0.md": "# Release notes\n",
  "docs/plan.md": "# The plan for 1.0\n",
  "docs/charter.md": "# Charter of boros 0.5\n\nVersion 1.0 is declared by the owner.\n",
  "tools/v1.0.ts": "export const one = 1;\n",
  "tools/plan.txt": "# The plan for 1.0\n",
  "packages/kernel/package.json": JSON.stringify({ name: "@boros/kernel", dependencies: { zod: "4.6.7" } }),
  "packages/kernel/src/shared/parse.ts": 'import { z } from "zod";\nimport { parse } from "yaml";\n',
  "packages/kernel/src/state/state.ts": 'import "../scheduling/open.ts";\n',
  "packages/kernel/src/scheduling/open.ts": 'import "../state/state.ts";\n',
  "packages/kernel/src/state/tests/state.test.ts": 'import "./states.json";\n',
  "packages/kernel/src/state/tests/states.json": "[]",
  "packages/kernel/src/state/tests/unread.json": "[]",
  "packages/application/src/gates/gate.ts": 'import "../planning/plan.ts";\n',
  "packages/cli/src/history/history.ts": 'import "../service/serve.ts";\n',
  "packages/adapters/workspace-git/src/reading/patch.ts": 'import "../seal/seal.ts";\n',
  "packages/adapters/issues-github/src/checks/checks.ts": 'import "../issues/visible.ts";\n',
  "packages/adapters/notices-mail/src/mail.test.ts": "",
  "packages/jobs/src/tests/stop.test.ts": 'import "./states.json";\n',
  "packages/jobs/src/tests/states.json": "[]",
  "packages/jobs/src/tests/unread.json": "[]",
  "packages/api/src/feed.test.ts": "",
  "tools/mutation/src/runs/tree.ts": 'import "../verdict/offer.ts";\n',
  "tools/verify/src/shared/imports.ts": 'import "../names/swept.ts";\n',
  "tools/sweep/src/count.test.ts": "",
  "packages/kernel/src/shared/marked.ts": "// unobservable: the reason names no kind\nrun();\n",
  "packages/kernel/src/shared/typed.ts":
    "// unobservable: types: one\na();\n// unobservable: types: two\nb();\n",
  "packages/kernel/src/shared/tests/marked.test.ts": "// unobservable: a test is never tried\nrun();\n",
  "packages/kernel/src/shared/marked.mts": "// unobservable: the gate reads no such file\nrun();\n",
};

const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-every-file-"));
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
  writeFileSync(join(fixtureRoot, path), text);
}

describe("the rules that hold for every file of a repository", () => {
  it("refuse a line that turns a check off in every file of code, a line of code marked with no kind or past the count, an import against the order of the folders of its package, a loose file, a loose test of the kernel, a test of a small package beside what it tests, data among the tests of either that no test reads, and a document named after 1.0", () => {
    const findings = everyFileFindings({ root: fixtureRoot, paths: Object.keys(TEXT_OF_EACH_FIXTURE_PATH) });

    expect(findings.map((finding) => `${finding.rule} at ${finding.where}`)).toEqual([
      "boros/no-suppression at packages/kernel/src/ids.test.ts:1",
      "boros/no-suppression at packages/cli/src/main.mts:2",
      "boros/no-suppression at tools/script.mjs:2",
      "boros/no-suppression at tools/old.js:1",
      "boros/package-edge at packages/kernel/src/shared/parse.ts:2",
      "boros/application-folder at packages/application/src/gates/gate.ts:1",
      "boros/command-line-folder at packages/cli/src/main.mts",
      "boros/command-line-folder at packages/cli/src/history/history.ts:1",
      "boros/kernel-folder at packages/kernel/src/ids.test.ts",
      "boros/kernel-folder at packages/kernel/src/state/tests/unread.json",
      "boros/kernel-folder at packages/kernel/src/state/state.ts:1",
      "boros/adapter-folder at packages/adapters/workspace-git/src/reading/patch.ts:1",
      "boros/adapter-folder at packages/adapters/issues-github/src/checks/checks.ts:1",
      "boros/small-package-test-folder at packages/jobs/src/tests/unread.json",
      "boros/small-package-test-folder at packages/api/src/feed.test.ts",
      "boros/small-package-test-folder at packages/adapters/notices-mail/src/mail.test.ts",
      "boros/tool-folder at tools/mutation/src/runs/tree.ts:1",
      "boros/tool-folder at tools/verify/src/shared/imports.ts:1",
      "boros/tool-folder at tools/sweep/src/count.test.ts",
      "boros/unobservable-kind at packages/kernel/src/shared/marked.ts:1",
      "boros/unobservable-count at packages/kernel",
      "boros/release-name at docs/release-1.0.md",
      "boros/release-name at docs/plan.md:1",
    ]);
  });

  it("are refused when the repository has no file of code and no package, since the checks would have read nothing", () => {
    expect(everyFileFindings({ root: fixtureRoot, paths: ["docs/notes.md"] })).toEqual([
      {
        rule: "boros/check-matched-nothing",
        where: "**/*.ts",
        problem:
          "The check boros/no-suppression found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/*/package.json",
        problem: "The check boros/package-edge found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/application/src/**",
        problem:
          "The check boros/application-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/cli/src/**",
        problem:
          "The check boros/command-line-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/kernel/src/**",
        problem: "The check boros/kernel-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/adapters/workspace-git/src/**",
        problem:
          "The check boros/adapter-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/adapters/issues-github/src/**",
        problem:
          "The check boros/adapter-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/jobs/src/**",
        problem:
          "The check boros/small-package-test-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "packages/api/src/**",
        problem:
          "The check boros/small-package-test-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "tools/mutation/src/**",
        problem: "The check boros/tool-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "tools/verify/src/**",
        problem: "The check boros/tool-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
      {
        rule: "boros/check-matched-nothing",
        where: "tools/sweep/src/**",
        problem: "The check boros/tool-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
    ]);
  });
});
