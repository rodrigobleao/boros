import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type EndedTest, refusalOfTestsSkippedOnMacos } from "../sandbox-tests-skipped.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const REASON =
  "pnpm check:sandbox fails on macOS when a test is skipped, since a skipped test proves nothing about the sandbox. macOS starts no sandbox inside another: run the command where no sandbox holds it.";

const PASSES = 'it("passes", () => expect(1).toBe(1));\n';
const FAILS = 'it("fails", () => expect(1).toBe(2));\n';
const SKIPS_ONE_OF_TWO = `${PASSES}it.skipIf(true)("needs a sandbox", () => {});\n`;
const SKIPS_ALL = 'describe.skipIf(true)("a held command", () => {\n  it("writes nowhere", () => {});\n});\n';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function endedTest(fullName: string, state: string): EndedTest {
  return {
    fullName,
    module: { relativeModuleId: "packages/one/src/held.test.ts" },
    result: () => ({ state }),
  };
}

function configOfForgeReportingFor(platform: NodeJS.Platform): string {
  const forge = JSON.stringify(join(REPOSITORY_ROOT, "vitest.forge.config.ts"));
  const reporter = JSON.stringify(join(import.meta.dirname, "..", "sandbox-tests-skipped.ts"));
  return [
    `import config from ${forge};`,
    `import { SandboxTestsSkippedReporter } from ${reporter};`,
    `const reporters = ["default", new SandboxTestsSkippedReporter("${platform}")];`,
    "export default { ...config, test: { ...config.test, reporters } };",
    "",
  ].join("\n");
}

function runTestFilesReportingFor(platform: NodeJS.Platform, files: Readonly<Record<string, string>>) {
  const root = mkdtempSync(join(tmpdir(), "boros-verify-sandbox-skipped-"));
  roots.push(root);
  const folder = join(root, "packages", "one", "src");
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const config = join(root, "reporting.config.ts");
  writeFileSync(config, configOfForgeReportingFor(platform));
  const vitest = join(REPOSITORY_ROOT, "node_modules", "vitest", "vitest.mjs");
  const { status, stdout } = spawnSync(
    process.execPath,
    [vitest, "run", "--config", config, "--root", root, "--globals"],
    { env: { PATH: process.env["PATH"] }, encoding: "utf8" },
  );
  return { status, lines: stdout.split("\n") };
}

describe("the refusal of the tests of the sandbox that were skipped", () => {
  it("names on macOS each skipped test, with its file and the reason, and no other test", () => {
    const tests = [
      endedTest("a held command > writes nowhere", "skipped"),
      endedTest("passes", "passed"),
      endedTest("fails", "failed"),
      endedTest("a held command > reaches no host", "skipped"),
    ];

    expect(refusalOfTestsSkippedOnMacos("darwin", tests)).toBe(
      [
        "A test was skipped, since no sandbox works here: packages/one/src/held.test.ts > a held command > writes nowhere",
        "A test was skipped, since no sandbox works here: packages/one/src/held.test.ts > a held command > reaches no host",
        REASON,
      ].join("\n"),
    );
  });

  it.each<[NodeJS.Platform, string, string]>([
    ["linux", "a skipped test, which fails nothing there", "skipped"],
    ["linux", "a test that passed", "passed"],
    ["linux", "a failed test, which fails the run by itself", "failed"],
    ["darwin", "a test that passed", "passed"],
    ["darwin", "a failed test, which fails the run by itself", "failed"],
  ])("is not made on %s for %s", (platform, _, state) => {
    expect(refusalOfTestsSkippedOnMacos(platform, [endedTest("one", state)])).toBeUndefined();
  });
});

describe("a run of tests that reports the skipped tests of the sandbox", () => {
  const someSkipped = { "all.test.ts": SKIPS_ALL, "one.test.ts": SKIPS_ONE_OF_TWO };

  it("fails on macOS when nothing failed and tests were skipped, one alone or a whole file, and ends with their names and the reason, each on a line of its own", () => {
    const { status, lines } = runTestFilesReportingFor("darwin", someSkipped);

    expect(status).toBe(1);
    expect(lines.slice(-4, -2).toSorted()).toEqual([
      "A test was skipped, since no sandbox works here: packages/one/src/all.test.ts > a held command > writes nowhere",
      "A test was skipped, since no sandbox works here: packages/one/src/one.test.ts > needs a sandbox",
    ]);
    expect(lines.slice(-2)).toEqual([REASON, ""]);
  });

  it("passes on Linux when tests were skipped, and refuses nothing", () => {
    const { status, lines } = runTestFilesReportingFor("linux", someSkipped);

    expect(status).toBe(0);
    expect(lines).not.toContain(REASON);
  });

  it("passes on macOS when nothing was skipped", () => {
    const { status, lines } = runTestFilesReportingFor("darwin", { "one.test.ts": PASSES });

    expect(status).toBe(0);
    expect(lines).not.toContain(REASON);
  });

  it.each<NodeJS.Platform>(["darwin", "linux"])("fails on %s when a test failed", (platform) => {
    const { status, lines } = runTestFilesReportingFor(platform, { "one.test.ts": `${PASSES}${FAILS}` });

    expect(status).toBe(1);
    expect(lines).not.toContain(REASON);
  });
});
