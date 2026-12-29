import { describe, expect, it } from "vitest";
import {
  isNamedPathInRepository,
  pathMentionFindings,
  scriptMentionFindings,
  testMentionFindings,
} from "../doc-paths.ts";

const REPOSITORY_PATHS = [
  "AGENTS.md",
  "packages/kernel/src/index.ts",
  "packages/adapters/store-sqlite/package.json",
  "tools/verify/src/cli.ts",
  "docs/measurements.md",
  ".github/workflows/verify.yml",
  ".claude/skills/names-not-comments/SKILL.md",
  "lint-rules/README.md",
  "packages/adapters/runtime-claude/src/isolation.test.ts",
];

const ROOT_PACKAGE_JSON = JSON.stringify({ scripts: { verify: "a", rules: "b", "check:dependencies": "c" } });

describe("a path that a document names", () => {
  it.each([
    ["a file", "packages/kernel/src/index.ts"],
    ["a folder", "packages/kernel"],
    ["a folder written with its slash", "tools/verify/"],
    ["a pattern of files", "packages/adapters/*"],
    ["a pattern that starts inside a name", "packages/adapters/store-*"],
    ["a placeholder", "packages/adapters/<name>/package.json"],
    ["a choice of names", "tools/{verify,mutation}"],
  ])("is in the repository when it is %s that exists", (_what, namedPath) => {
    expect(isNamedPathInRepository(namedPath, REPOSITORY_PATHS)).toBe(true);
  });

  it.each([
    ["a file that is gone", "packages/kernel/src/gone.ts"],
    ["the start of a name that is not a folder", "packages/kern"],
    ["a folder that is gone", "packages/kernel/src/work/"],
    ["a pattern that matches nothing", "packages/web/*"],
  ])("is not in the repository when it is %s", (_what, namedPath) => {
    expect(isNamedPathInRepository(namedPath, REPOSITORY_PATHS)).toBe(false);
  });

  it("is refused when it is gone, with the line, the path and the fix", () => {
    const document = { path: "docs/tour.md", text: "# Tour\n\nSee `packages/kernel/src/gone.ts`.\n" };

    expect(pathMentionFindings(document, REPOSITORY_PATHS)).toEqual([
      {
        rule: "boros/doc-path",
        where: "docs/tour.md:3",
        problem: "It names packages/kernel/src/gone.ts, which is not in the repository.",
        fix: "Write the path as it is now, or take the sentence out. Follow a path that planned work will make with (planned), and a made-up one with (example), after the closing backtick.",
      },
    ]);
  });

  it.each(["packages/", "tools/", "docs/", "lint-rules/", ".github/", ".claude/"])(
    "is read under the folder %s",
    (folder) => {
      const document = { path: "AGENTS.md", text: `\`${folder}gone.md\`\n` };

      expect(pathMentionFindings(document, REPOSITORY_PATHS).map((finding) => finding.problem)).toEqual([
        `It names ${folder}gone.md, which is not in the repository.`,
      ]);
    },
  );

  it("is read when it starts from here, and is named without the dot", () => {
    const document = { path: "AGENTS.md", text: "`./tools/gone.ts` and `./tools/verify/src/cli.ts`\n" };

    expect(pathMentionFindings(document, REPOSITORY_PATHS).map((finding) => finding.problem)).toEqual([
      "It names tools/gone.ts, which is not in the repository.",
    ]);
  });

  it("is read as written when a dot and a slash come only later in it", () => {
    const document = { path: "AGENTS.md", text: "`tools/verify/./src/cli.ts`\n" };

    expect(pathMentionFindings(document, REPOSITORY_PATHS).map((finding) => finding.problem)).toEqual([
      "It names tools/verify/./src/cli.ts, which is not in the repository.",
    ]);
  });

  it("is read without the anchor or the line that follow it", () => {
    const document = {
      path: "AGENTS.md",
      text: "`docs/measurements.md#phase-1` `tools/verify/src/cli.ts:12` `tools/verify/src/cli.ts:12-14`\n",
    };

    expect(pathMentionFindings(document, REPOSITORY_PATHS)).toEqual([]);
  });

  it("is each one refused on its own line, several on one line", () => {
    const document = { path: "AGENTS.md", text: "`tools/a.ts`\n\n`tools/b.ts` and `tools/c.ts`\n" };

    expect(pathMentionFindings(document, REPOSITORY_PATHS).map((finding) => finding.where)).toEqual([
      "AGENTS.md:1",
      "AGENTS.md:3",
      "AGENTS.md:3",
    ]);
  });

  it.each([
    ["planned work will make", "`packages/kernel/src/new.ts` (planned) will hold it."],
    ["is made up", "As in `packages/adapters/x/package.json` (example)."],
  ])("is let through when it is marked as a path that %s", (_what, text) => {
    expect(pathMentionFindings({ path: "docs/design/a-note.md", text }, REPOSITORY_PATHS)).toEqual([]);
  });

  it.each([
    ["a mark with no space before it", "`packages/kernel/src/new.ts`(planned)"],
    ["another word in brackets", "`packages/kernel/src/new.ts` (later)"],
    ["a mark on a path before it", "`packages/kernel/src/old.ts` (planned) and `packages/kernel/src/new.ts`"],
  ])("is refused with %s", (_what, text) => {
    expect(pathMentionFindings({ path: "docs/design/a-note.md", text }, REPOSITORY_PATHS)).toHaveLength(1);
  });

  it.each([
    ["a name outside the folders of the repository", "`src/gone.ts` `runtime-claude/src/smoke.ts`"],
    ["a route of the API", "`/v1/openapi.json`"],
    ["a name of a rule", "`boros/no-loose-number`"],
    ["words with a space", "`packages/kernel and more`"],
    ["a path outside backticks", "packages/kernel/src/gone.ts"],
  ])("is not read in %s", (_what, text) => {
    expect(pathMentionFindings({ path: "AGENTS.md", text }, REPOSITORY_PATHS)).toEqual([]);
  });
});

describe("a script that the guide names", () => {
  it("is refused when the package file of the root does not have it, with the line and the fix", () => {
    const guide = { path: "AGENTS.md", text: "| `pnpm verify` |\n| `pnpm lint` |\n" };

    expect(scriptMentionFindings(guide, ROOT_PACKAGE_JSON)).toEqual([
      {
        rule: "boros/doc-script",
        where: "AGENTS.md:2",
        problem: "It names the script lint, which the package.json of the root does not have.",
        fix: "Name a script of the package.json of the root as it is now, or add the script there.",
      },
    ]);
  });

  it("is read after run, with the signs a name of a script may have", () => {
    const guide = { path: "AGENTS.md", text: "`pnpm run check:dependencies` and `pnpm run sbom`\n" };

    expect(scriptMentionFindings(guide, ROOT_PACKAGE_JSON).map((finding) => finding.problem)).toEqual([
      "It names the script sbom, which the package.json of the root does not have.",
    ]);
  });

  it.each(["exec vitest run", "install", "add zod", "dlx tsx"])(
    "is not a command of pnpm: pnpm %s",
    (command) => {
      expect(
        scriptMentionFindings({ path: "AGENTS.md", text: `\`pnpm ${command}\`` }, ROOT_PACKAGE_JSON),
      ).toEqual([]);
    },
  );

  it("is refused for each script when the package file has none", () => {
    const guide = { path: "AGENTS.md", text: "`pnpm verify`\n" };

    expect(scriptMentionFindings(guide, "{}")).toHaveLength(1);
  });

  it("is read by its name only, whatever the script runs", () => {
    const guide = { path: "AGENTS.md", text: "`pnpm verify`\n" };

    expect(scriptMentionFindings(guide, JSON.stringify({ scripts: { verify: ["a", "b"] } }))).toEqual([]);
  });

  it("is not a property that every object has", () => {
    const guide = { path: "AGENTS.md", text: "`pnpm constructor`\n" };

    expect(scriptMentionFindings(guide, ROOT_PACKAGE_JSON)).toHaveLength(1);
  });
});

describe("a test that the threat model names", () => {
  it("is found by the name of its file, anywhere in the repository", () => {
    const threatModel = {
      path: "docs/threat-model.md",
      text: "| `isolation.test.ts`, `runtime-claude/src/isolation.test.ts` |\n",
    };

    expect(testMentionFindings(threatModel, REPOSITORY_PATHS)).toEqual([]);
  });

  it("is refused when no file of the repository is it, with the line and the fix", () => {
    const threatModel = { path: "docs/threat-model.md", text: "# Threats\n| `seal.test.ts` |\n" };

    expect(testMentionFindings(threatModel, REPOSITORY_PATHS)).toEqual([
      {
        rule: "boros/doc-test",
        where: "docs/threat-model.md:2",
        problem: "It names the test seal.test.ts, which no file of the repository is.",
        fix: "Name the test file that proves the control as it is now, or say that the control has no proof yet.",
      },
    ]);
  });

  it.each([
    ["the end of a longer name", "`lation.test.ts`"],
    ["a folder it is not in", "`kernel/src/isolation.test.ts`"],
  ])("is refused when it is only %s", (_what, text) => {
    expect(testMentionFindings({ path: "docs/threat-model.md", text }, REPOSITORY_PATHS)).toHaveLength(1);
  });

  it("is found when it is named by its whole path", () => {
    const text = "`packages/adapters/runtime-claude/src/isolation.test.ts`";

    expect(testMentionFindings({ path: "docs/threat-model.md", text }, REPOSITORY_PATHS)).toEqual([]);
  });
});
