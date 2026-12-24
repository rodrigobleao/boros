import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { everyFileFindings } from "./every-file.ts";

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "packages/kernel/src/ids.test.ts": "// @ts-expect-error\nexport const one: number = 'one';\n",
  "packages/cli/src/main.mts": "export const two = 2;\n// biome-ignore lint: a reason\n",
  "tools/script.mjs": "#!/usr/bin/env node\n/* v8 ignore next */\n",
  "tools/old.js": "// eslint-disable\n",
  "packages/kernel/src/clean.ts": "// a comment that turns nothing off\nexport const three = 3;\n",
  "docs/notes.md": "// @ts-ignore is what a document may name\n",
};

const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-every-file-"));
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
  writeFileSync(join(fixtureRoot, path), text);
}

describe("the rules that hold for every file of a repository", () => {
  it("refuse a line that turns a check off in every file of code, swept or not, and read no document", () => {
    const findings = everyFileFindings({ root: fixtureRoot, paths: Object.keys(TEXT_OF_EACH_FIXTURE_PATH) });

    expect(findings.map((finding) => `${finding.rule} at ${finding.where}`)).toEqual([
      "boros/no-suppression at packages/kernel/src/ids.test.ts:1",
      "boros/no-suppression at packages/cli/src/main.mts:2",
      "boros/no-suppression at tools/script.mjs:2",
      "boros/no-suppression at tools/old.js:1",
    ]);
  });
});
