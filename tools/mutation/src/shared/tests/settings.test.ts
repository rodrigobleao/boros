import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { writeIn } from "../../testing/shop.ts";
import { named, pnpmPackages, settingsOf } from "../settings.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-settings-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let projects = 0;
/** A new folder that holds the given files, and nothing else. */
function project(files: Readonly<Record<string, string>>): string {
  const root = join(folder, `project-${++projects}`);
  for (const [file, text] of Object.entries(files)) writeIn(root, file, text);
  return root;
}

const USUAL = {
  tests: ["**/*.test.ts"],
  notTried: ["**/testing/**", "**/fixtures/**"],
  notCopied: [],
  notInARun: [],
  keptVerdicts: true,
};

describe("a file that patterns name", () => {
  it("is one that any of them names, with a star for a name and two for any folders", () => {
    expect(named("packages/shop/src/deep/price.ts", ["docs/**", "packages/*/src/**"])).toBe(true);
    expect(named("packages/shop/lib/price.ts", ["docs/**", "packages/*/src/**"])).toBe(false);
    expect(named("price.test.ts", ["**/*.test.ts"])).toBe(true);
    expect(named("price.ts", [])).toBe(false);
  });
});

describe("the packages that a workspace of pnpm names", () => {
  it("are the patterns of its list, bare or between quotes, whatever else the file holds", () => {
    const text = [
      "# The packages.",
      "packages:",
      '  - "packages/*"',
      "  - 'apps/*'",
      "",
      "  # the tools too",
      "  - tools/* # every one",
      "overrides:",
      '  "zod": "4.6.7"',
      "onlyBuiltDependencies:",
      "  - esbuild",
    ].join("\n");
    expect(pnpmPackages(text)).toEqual(["packages/*", "apps/*", "tools/*"]);
  });

  it("are none in a file that has no such list, and none of the entries of another list", () => {
    expect(pnpmPackages("onlyBuiltDependencies:\n  - esbuild\n")).toEqual([]);
    expect(pnpmPackages("  - esbuild\npackages:\n")).toEqual([]);
    expect(pnpmPackages("")).toEqual([]);
  });
});

describe("what is true of a project", () => {
  it("is the usual for one package: its code under src, tests named as tests, what only they use not tried", () => {
    const root = project({ "package.json": '{ "name": "one" }' });
    expect(settingsOf(root)).toEqual({ sources: ["src/**"], ...USUAL });
  });

  it("has the code under src of each package that a workspace of npm names", () => {
    const root = project({ "package.json": '{ "workspaces": ["packages/*", "tools/check"] }' });
    expect(settingsOf(root).sources).toEqual(["packages/*/src/**", "tools/check/src/**"]);
  });

  it("has the code under src of each package that a workspace of pnpm names, and of none that it takes out", () => {
    const root = project({
      "package.json": "{}",
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "!packages/old"\n',
    });
    expect(settingsOf(root)).toEqual({ sources: ["packages/*/src/**"], ...USUAL });
  });

  it("is one package when the file of pnpm names no packages, as when it only holds its settings", () => {
    const root = project({ "package.json": "{}", "pnpm-workspace.yaml": "overrides:\n  zod: 4.6.7\n" });
    expect(settingsOf(root).sources).toEqual(["src/**"]);
  });

  it("is what the project tells, key by key, and the usual for what it does not tell", () => {
    const all = {
      sources: ["lib/**"],
      tests: ["spec/**"],
      notTried: ["lib/made/**"],
      notCopied: ["data"],
      notInARun: ["spec/serving/**"],
      keptVerdicts: false,
    };
    const whole = project({ "package.json": "{}", "mutation.json": JSON.stringify(all) });
    expect(settingsOf(whole)).toEqual(all);

    const some = project({
      "package.json": '{ "workspaces": ["packages/*"] }',
      "mutation.json": '{ "notTried": [] }',
    });
    expect(settingsOf(some)).toEqual({ ...USUAL, sources: ["packages/*/src/**"], notTried: [] });
  });

  it("keeps verdicts when the project says so, as when it says nothing of them", () => {
    const root = project({ "package.json": "{}", "mutation.json": '{ "keptVerdicts": true }' });
    expect(settingsOf(root)).toEqual({ ...USUAL, sources: ["src/**"] });
  });

  it.each(['"yes"', "1", "[]", "null"])("refuses %s for whether verdicts are kept", (value) => {
    const root = project({ "package.json": "{}", "mutation.json": `{ "keptVerdicts": ${value} }` });
    expect(() => settingsOf(root)).toThrow(
      /^mutation\.json is not what this tool reads\.\n✖ .*\n {2}→ at keptVerdicts\nIts keys are .*, and "keptVerdicts", which is true or false\. Correct what is named above, or take it out\.$/,
    );
  });

  it("does not read how the packages are named when the project tells where its code is", () => {
    const root = project({
      "package.json": '{ "workspaces": "everything" }',
      "mutation.json": '{ "sources": ["lib/**"] }',
    });
    expect(settingsOf(root).sources).toEqual(["lib/**"]);
  });

  it("refuses a key that it does not know, naming it and the keys that there are", () => {
    const root = project({ "package.json": "{}", "mutation.json": '{ "source": ["lib/**"] }' });
    expect(() => settingsOf(root)).toThrow(
      new Error(
        'mutation.json is not what this tool reads.\n✖ Unrecognized key: "source"\nIts keys are "sources", "tests", "notTried", "notCopied" and "notInARun", each a list of patterns of paths from the root, and "keptVerdicts", which is true or false. Correct what is named above, or take it out.',
      ),
    );
  });

  it("refuses a value that is no list of patterns, and settings that are not JSON, saying which file", () => {
    const wrong = project({ "package.json": "{}", "mutation.json": '{ "tests": "spec" }' });
    expect(() => settingsOf(wrong)).toThrow(
      /^mutation\.json is not what this tool reads\.\n✖ .*\n {2}→ at tests\n/,
    );

    const broken = project({ "package.json": "{}", "mutation.json": "{ sources }" });
    expect(() => settingsOf(broken)).toThrow(/^mutation\.json is not JSON\. SyntaxError: /);

    const noPackage = project({ "package.json": "{ name }" });
    expect(() => settingsOf(noPackage)).toThrow(/^package\.json is not JSON\. SyntaxError: /);
  });

  it("refuses a folder that is no project, and says where to start the tool", () => {
    const root = project({ "README.md": "No project.\n" });
    expect(() => settingsOf(root)).toThrow(
      new Error(
        `${root} has no package.json, so it is not the folder of a project. Start the tool in that folder, or name it with --root.`,
      ),
    );
  });
});
