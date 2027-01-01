import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PATCH_VARIABLE } from "../change-under-review.ts";
import { KEPT_LOG_DIR } from "../constants.ts";
import { SMALLEST_PACKAGES_HELD_BY_FOLDERS } from "../testing/smallest-packages.ts";

const COMMAND_OF_THE_RULES = join(import.meta.dirname, "..", "cli.ts");
const ROOT_OF_THIS_REPOSITORY = join(import.meta.dirname, "..", "..", "..", "..");
const EXIT_OF_BROKEN_RULES = 1;
const EXIT_OF_WRONG_USE = 2;
const EXIT_OF_RULES_THAT_HOLD = 0;
const USAGE = `Usage: pnpm rules [--as-if-swept <prefix or file>...]

Checks the rules of the repository. With --as-if-swept, the files under each prefix are also
held to the rule of names and no comments, as if they were enrolled in the sweep.
`;
const LINES_OF_THE_RECORD_ALLOWED_PAST_THE_LIMIT = 88;

const ROW_OF_A_LINT_RULE = /^\| `boros\/[a-z0-9-]+`/gm;
const TEXT_OF_THE_LINT_RULES_README = readFileSync(
  join(ROOT_OF_THIS_REPOSITORY, "lint-rules/README.md"),
  "utf8",
);
const TEXT_OF_EACH_LINT_RULE_FILE = Object.fromEntries(
  readdirSync(join(ROOT_OF_THIS_REPOSITORY, "lint-rules"))
    .filter((name) => name.endsWith(".grit"))
    .map((name) => [
      `lint-rules/${name}`,
      readFileSync(join(ROOT_OF_THIS_REPOSITORY, "lint-rules", name), "utf8"),
    ]),
);

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "AGENTS.md": "# Working in this repository\n",
  "docs/glossary.md": "# Glossary\n",
  "docs/adr/0001-a-decision.md": "# 0001. A decision\n",
  "docs/adr/0017-a-stream-can-be-stopped-taken-up-again-and-let-in.md": "line\n".repeat(
    LINES_OF_THE_RECORD_ALLOWED_PAST_THE_LIMIT,
  ),
  "docs/parity/capabilities.yaml":
    "capabilities:\n  - id: one\n    capability: one thing\n    status: kept\n",
  "biome.json": readFileSync(join(ROOT_OF_THIS_REPOSITORY, "biome.json"), "utf8"),
  "lint-rules/fixture-config/biome.json": readFileSync(
    join(ROOT_OF_THIS_REPOSITORY, "lint-rules/fixture-config/biome.json"),
    "utf8",
  ),
  "lint-rules/README.md": `${TEXT_OF_THE_LINT_RULES_README.match(ROW_OF_A_LINT_RULE)?.join("\n")}\n`,
  ...TEXT_OF_EACH_LINT_RULE_FILE,
  "packages/kernel/src/shared/commented.ts":
    "// a comment in code that was not swept\nexport const three = 3;\n",
  ...SMALLEST_PACKAGES_HELD_BY_FOLDERS,
  "packages/kernel/package.json": JSON.stringify({ name: "@boros/kernel", dependencies: { zod: "4.6.7" } }),
  "pnpm-workspace.yaml": "minimumReleaseAge: 1440\nallowBuilds: {}\n",
  "packages/kernel/src/shared/tests/ids.test.ts":
    "export const one = 1;\n// @ts-expect-error\nexport const two: number = 'two';\n",
};

const NOTICE_OF_NO_CHANGE_UNDER_REVIEW =
  "No change under review: BOROS_PATCH names no patch and git finds no origin/main to compare with. The rule of names and no comments holds only for the prefixes swept in tools/verify/src/names/swept.ts, not for the lines a change adds elsewhere.\n\n";

const RECORDED_LINE = `${KEPT_LOG_DIR}/events/StreamMerged.into-the-trunk.json`;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function makeFixtureRepository(): string {
  const repositoryRoot = mkdtempSync(join(tmpdir(), "boros-verify-cli-"));
  roots.push(repositoryRoot);
  for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
    mkdirSync(join(repositoryRoot, path, ".."), { recursive: true });
    writeFileSync(join(repositoryRoot, path), text);
  }
  cpSync(join(ROOT_OF_THIS_REPOSITORY, KEPT_LOG_DIR), join(repositoryRoot, KEPT_LOG_DIR), {
    recursive: true,
  });
  execFileSync("git", ["init", "--quiet"], { cwd: repositoryRoot });
  return repositoryRoot;
}

function commitAsTheTrunk(repositoryRoot: string): void {
  const gitAsTester = [
    "-c",
    "user.name=tester",
    "-c",
    "user.email=tester@example.test",
    "-c",
    "commit.gpgsign=false",
  ];
  execFileSync("git", ["add", "--all"], { cwd: repositoryRoot });
  execFileSync("git", [...gitAsTester, "commit", "--quiet", "--message", "the trunk"], {
    cwd: repositoryRoot,
  });
  execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: repositoryRoot });
}

function runRulesIn(repositoryRoot: string, patch?: string) {
  const { [PATCH_VARIABLE]: _patchOfTheRunner, ...environment } = process.env;
  const patchFile = join(repositoryRoot, "..", `${repositoryRoot.split("/").at(-1)}.patch`);
  roots.push(patchFile);
  if (patch !== undefined) writeFileSync(patchFile, patch);
  return spawnSync(process.execPath, [COMMAND_OF_THE_RULES], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: patch === undefined ? environment : { ...environment, [PATCH_VARIABLE]: patchFile },
  });
}

const fixture = makeFixtureRepository();

describe("the command of the repository rules", () => {
  it("refuses a line that turns a check off in a file that was not swept, and says so on its error output", () => {
    const rules = runRulesIn(fixture, "");

    expect(rules.stdout).toBe("Repository rules: 1 broken.\n");
    expect(rules.stderr).toBe(
      "packages/kernel/src/shared/tests/ids.test.ts:2  boros/no-suppression\n  This line turns a check off: @ts-expect-error.\n  fix: Make the code pass the check. To show that one type is not accepted where another is expected, use expectTypeOf from vitest, which the type check reads. When the check is wrong, change the check in a change of its own.\n\n",
    );
    expect(rules.status).toBe(EXIT_OF_BROKEN_RULES);
  });

  it("says that the rules hold when nothing breaks them", () => {
    const repositoryRoot = makeFixtureRepository();
    rmSync(join(repositoryRoot, "packages/kernel/src/shared/tests/ids.test.ts"));

    const rules = runRulesIn(repositoryRoot, "");

    expect([rules.stdout, rules.stderr, rules.status]).toEqual([
      "Repository rules: all hold.\n",
      "",
      EXIT_OF_RULES_THAT_HOLD,
    ]);
  });

  it("takes a change that adds a recorded line to the kept log", () => {
    const added = `${KEPT_LOG_DIR}/events/StreamMerged.after-a-rebase.json`;
    const patch = `diff --git a/${added} b/${added}\nnew file mode 100644\n--- /dev/null\n+++ b/${added}\n@@ -0,0 +1 @@\n+{}\n`;

    const rules = runRulesIn(fixture, patch);

    expect(rules.stdout).toBe("Repository rules: 1 broken.\n");
    expect(rules.stderr).not.toContain("boros/kept-log");
  });

  it("refuses a change that edits a recorded line of the kept log, which the patch of the change says", () => {
    const patch = `diff --git a/${RECORDED_LINE} b/${RECORDED_LINE}\nindex 1..2 100644\n--- a/${RECORDED_LINE}\n+++ b/${RECORDED_LINE}\n@@ -1 +1 @@\n-{}\n+{ }\n`;

    const rules = runRulesIn(fixture, patch);

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain(
      `${RECORDED_LINE}  boros/kept-log\n  The change edits a recorded line of the kept log.`,
    );
    expect(rules.status).toBe(EXIT_OF_BROKEN_RULES);
  });

  it("refuses a kind of event that has no recorded line in the repository", () => {
    const repositoryRoot = makeFixtureRepository();
    rmSync(join(repositoryRoot, KEPT_LOG_DIR, "events/EntryGatesAwaited.after-a-review.json"));

    const rules = runRulesIn(repositoryRoot);

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain(
      `${KEPT_LOG_DIR}/events  boros/kept-log\n  The event EntryGatesAwaited has no recorded line.`,
    );
  });

  it("refuses an optional field that no file of the kept log holds, and each file that it cannot read", () => {
    const repositoryRoot = makeFixtureRepository();
    const pathInKeptLog = (name: string) => join(repositoryRoot, KEPT_LOG_DIR, name);
    rmSync(pathInKeptLog("events/PlanningStarted.stands-in.json"));
    writeFileSync(pathInKeptLog("events/StreamMerged.cut-short.json"), '{ "body": {');
    writeFileSync(pathInKeptLog("events/StreamMerged.with-no-body.json"), "{}");

    const { stdout, stderr } = runRulesIn(repositoryRoot);

    expect(stdout).toBe("Repository rules: 4 broken.\n");
    expect(stderr).toContain("event PlanningStarted holds its optional field standsInFor.");
    expect(stderr.match(/[\w.-]+(?= {2}boros\/kept-log\n {2}The check cannot read)/g)).toEqual([
      "StreamMerged.cut-short.json",
      "StreamMerged.with-no-body.json",
    ]);
    expect(stderr).toContain("The check cannot read this recorded line: SyntaxError: ");
  });

  it("compares the kept log with where the change left the trunk, when boros hands over no patch", () => {
    const repositoryRoot = makeFixtureRepository();
    commitAsTheTrunk(repositoryRoot);
    writeFileSync(join(repositoryRoot, RECORDED_LINE), '{ "meta": {}, "body": {} }\n');
    writeFileSync(join(repositoryRoot, "docs/glossary.md"), "# Glossary of the shop\n");

    const rules = runRulesIn(repositoryRoot);

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain(
      `${RECORDED_LINE}  boros/kept-log\n  The change edits a recorded line of the kept log.`,
    );
  });

  it("says that only the swept code is held when there is no patch and no trunk to compare with", () => {
    const rules = runRulesIn(fixture);

    expect(rules.stderr.startsWith(NOTICE_OF_NO_CHANGE_UNDER_REVIEW)).toBe(true);
  });

  it("holds the lines that the patch of the change adds outside swept code, and says why", () => {
    const touched = "packages/kernel/src/shared/commented.ts";
    const patch = `diff --git a/${touched} b/${touched}\n--- a/${touched}\n+++ b/${touched}\n@@ -0,0 +1 @@\n+// a comment in code that was not swept\n`;

    const rules = runRulesIn(fixture, patch);

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain(
      `${touched}:1  boros/no-comment\n  This is a comment, and the code of boros carries none but the kinds a program reads. The rule holds for this line because the change under review adds or changes it, though its package is not swept yet.\n`,
    );
    expect(rules.stderr).not.toContain(NOTICE_OF_NO_CHANGE_UNDER_REVIEW);
  });

  it("holds the lines that the change adds against where it left the trunk, when boros hands over no patch", () => {
    const repositoryRoot = makeFixtureRepository();
    commitAsTheTrunk(repositoryRoot);
    writeFileSync(
      join(repositoryRoot, "packages/kernel/src/shared/commented.ts"),
      "// a comment in code that was not swept\nexport const three = 3;\nexport function get(): void {}\n",
    );

    const rules = runRulesIn(repositoryRoot);

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain(
      "packages/kernel/src/shared/commented.ts:3  boros/function-name-says-nothing\n",
    );
    expect(rules.stderr).not.toContain("boros/no-comment");
  });

  it("holds a file to the rule of names and no comments as if it were enrolled, when asked", () => {
    const rules = spawnSync(
      process.execPath,
      [COMMAND_OF_THE_RULES, "--as-if-swept", "packages/kernel/src/shared/commented.ts"],
      { cwd: fixture, encoding: "utf8" },
    );

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain("packages/kernel/src/shared/commented.ts:1  boros/no-comment\n");
    expect(rules.status).toBe(EXIT_OF_BROKEN_RULES);
  });

  it.each([[["--as-if-swept"]], [["--swept", "packages/kernel/src/shared/commented.ts"]]])(
    "is refused with its usage when its arguments are %j",
    (commandArguments) => {
      const rules = spawnSync(process.execPath, [COMMAND_OF_THE_RULES, ...commandArguments], {
        cwd: fixture,
        encoding: "utf8",
      });

      expect([rules.stdout, rules.stderr, rules.status]).toEqual(["", USAGE, EXIT_OF_WRONG_USE]);
    },
  );

  it("refuses a workflow that names an action by a tag", () => {
    const repositoryRoot = makeFixtureRepository();
    mkdirSync(join(repositoryRoot, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(repositoryRoot, ".github/workflows/one.yml"),
      "on: push\npermissions: {}\njobs:\n  one:\n    steps:\n      - uses: actions/setup-node@v7\n",
    );

    const rules = runRulesIn(repositoryRoot);

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain(".github/workflows/one.yml  boros/workflow-pin\n");
  });

  it("refuses a file that is not in English", () => {
    const repositoryRoot = makeFixtureRepository();
    writeFileSync(join(repositoryRoot, "docs/notes.md"), `${["is", "so"].join("")} here\n`);

    const rules = runRulesIn(repositoryRoot, "");

    expect(rules.stdout).toBe("Repository rules: 2 broken.\n");
    expect(rules.stderr).toContain("docs/notes.md:1  boros/one-language\n");
  });

  it("refuses a dependency asked for by a range, and a proof of the threat model that is not there", () => {
    const repositoryRoot = makeFixtureRepository();
    writeFileSync(join(repositoryRoot, "package.json"), JSON.stringify({ dependencies: { zod: "^4.6.7" } }));
    writeFileSync(
      join(repositoryRoot, "docs/threat-model.md"),
      "| #   | Proof          |\n| --- | -------------- |\n| 1   | `gone.test.ts` |\n",
    );

    const rules = runRulesIn(repositoryRoot);

    expect(rules.stdout).toBe("Repository rules: 4 broken.\n");
    expect(rules.stderr).toContain("package.json  boros/dependencies-exact\n");
    expect(rules.stderr).toContain("docs/threat-model.md:3  boros/threat-model-proof\n");
    expect(rules.stderr).toContain("docs/threat-model.md:3  boros/doc-test\n");
  });
});
