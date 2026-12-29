import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOCK_PATH,
  lockFindings,
  MINIMUM_RELEASE_AGE_MINUTES,
  manifestFindings,
  settingsFileFindings,
  WORKSPACE_PATH,
  workspaceFindings,
} from "../dependencies.ts";

const MANIFEST_PATH = "packages/kernel/package.json";
const SETTINGS = `minimumReleaseAge: ${MINIMUM_RELEASE_AGE_MINUTES}\nallowBuilds: {}\n`;
const FROM_THE_REGISTRY = "    resolution: {integrity: sha512-AAAA}\n";

function manifestWith(versions: Record<string, unknown>, field = "dependencies") {
  return manifestFindings({ path: MANIFEST_PATH, text: JSON.stringify({ name: "x", [field]: versions }) });
}

function lockWith(...resolutions: string[]) {
  const entries = resolutions.map((resolution, index) => `  'one-${index}@1.0.0':\n${resolution}`).join("\n");
  return `lockfileVersion: '9.0'\n\npackages:\n\n${entries}\n`;
}

describe("the dependencies of this repository", () => {
  it("pass every check", () => {
    const root = join(import.meta.dirname, "../../../../..");
    const read = (path: string) => readFileSync(join(root, path), "utf8");
    expect(workspaceFindings(read(WORKSPACE_PATH))).toEqual([]);
    expect(lockFindings(read(LOCK_PATH))).toEqual([]);
    expect(manifestFindings({ path: "package.json", text: read("package.json") })).toEqual([]);
  });
});

describe("a manifest", () => {
  it("may ask for exact versions and for the packages of this repository", () => {
    expect(
      manifestWith({ zod: "4.6.7", next: "1.2.3-rc.1+build.5", "@boros/kernel": "workspace:*" }),
    ).toEqual([]);
  });

  it("is refused for each dependency that is not an exact version, in each list of dependencies", () => {
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const [finding] = manifestWith({ zod: "^4.6.7" }, field);
      expect(finding).toEqual({
        rule: "boros/dependencies-exact",
        where: MANIFEST_PATH,
        problem: "`zod` is asked for as `^4.6.7`.",
        fix: "Write the exact version, as `1.2.3`, or `workspace:*` for a package of this repository: the lock then says the same as the manifest, and nothing newer comes in by itself.",
      });
    }
    const asked = [
      "~1.2.3",
      "1.2",
      "latest",
      "workspace:^",
      "npm:zod@4.6.7",
      "github:a/b",
      "1.2.3 || 2.0.0",
      4,
    ];
    const problems = manifestWith(Object.fromEntries(asked.map((version, index) => [`p${index}`, version])));
    expect(problems).toHaveLength(asked.length);
  });

  it("is refused when it is not a manifest", () => {
    const [notJson] = manifestFindings({ path: MANIFEST_PATH, text: "{ name" });
    expect(notJson?.rule).toBe("boros/dependencies-unreadable");
    expect(notJson?.where).toBe(MANIFEST_PATH);
    expect(notJson?.problem).toContain("The check cannot read the file: SyntaxError");
    expect(notJson?.fix).toBe("Write it as the package manager documents it.");
    expect(manifestFindings({ path: MANIFEST_PATH, text: '"text"' })[0]?.problem).toContain(
      "cannot read the file: [",
    );
  });

  it("is read only in its lists of dependencies", () => {
    const text = JSON.stringify({ name: "x", version: "^1", scripts: { test: "^1" }, dependencies: "zod" });
    expect(manifestFindings({ path: MANIFEST_PATH, text })).toEqual([]);
  });
});

describe("the settings of the package manager", () => {
  it("are refused when the repository has none", () => {
    expect(workspaceFindings(undefined)).toEqual([
      {
        rule: "boros/dependencies-settings",
        where: WORKSPACE_PATH,
        problem: "The repository has no settings of the package manager.",
        fix: "Write pnpm-workspace.yaml with `minimumReleaseAge` and `allowBuilds`.",
      },
    ]);
  });

  it("are refused when they cannot be read", () => {
    expect(workspaceFindings("packages: [x\n")[0]?.problem).toContain("cannot read the file: YAMLParseError");
    expect(workspaceFindings("just a line\n")[0]?.problem).toContain("cannot read the file: [");
    const unreadable = [
      "allowBuilds: {}\nminimumReleaseAge: a day\n",
      `minimumReleaseAge: ${MINIMUM_RELEASE_AGE_MINUTES}\nallowBuilds: [esbuild]\n`,
      `${SETTINGS}overrides: 3\n`,
    ];
    expect(unreadable.map((text) => workspaceFindings(text).map((finding) => finding.rule))).toEqual([
      ["boros/dependencies-unreadable"],
      ["boros/dependencies-unreadable"],
      ["boros/dependencies-unreadable"],
    ]);
  });

  it("say how old a release must be, at the least the age of the check", () => {
    expect(workspaceFindings(SETTINGS)).toEqual([]);
    const [missing] = workspaceFindings("allowBuilds: {}\n");
    expect(missing).toEqual({
      rule: "boros/dependencies-release-age",
      where: WORKSPACE_PATH,
      problem: "The file does not say how old a release must be before it is installed.",
      fix: "Write `minimumReleaseAge: 1440` or more: a release that came out today may be withdrawn tomorrow, for a reason. One that must come in sooner is named in `minimumReleaseAgeExclude`.",
    });
    const younger = workspaceFindings(
      `minimumReleaseAge: ${MINIMUM_RELEASE_AGE_MINUTES - 1}\nallowBuilds: {}\n`,
    );
    expect(younger).toEqual([{ ...missing, problem: "The file lets a release in at 1439 minutes old." }]);
  });

  it("list the packages that may run a script when installed, and never let all of them", () => {
    const [missing] = workspaceFindings(`minimumReleaseAge: ${MINIMUM_RELEASE_AGE_MINUTES}\n`);
    expect(missing).toEqual({
      rule: "boros/dependencies-scripts",
      where: WORKSPACE_PATH,
      problem: "The file does not list the packages that may run a script when they are installed.",
      fix: "Write `allowBuilds:`, with `{}` when none may: what a later package manager does by default is not a decision of this repository.",
    });
    const [all] = workspaceFindings(`${SETTINGS}dangerouslyAllowAllBuilds: true\n`);
    expect(all?.rule).toBe("boros/dependencies-scripts");
    expect(all?.problem).toBe(
      "`dangerouslyAllowAllBuilds` lets every package run a script when it is installed.",
    );
    expect(all?.fix).toBe("Take it away, and name under `allowBuilds` each package that may.");
    expect(workspaceFindings(`${SETTINGS}dangerouslyAllowAllBuilds: false\n`)).toEqual([]);
    expect(workspaceFindings("allowBuilds:\n  esbuild: true\n").map((finding) => finding.rule)).toEqual([
      "boros/dependencies-release-age",
    ]);
  });

  it("are refused when they change where packages come from", () => {
    const keys = [
      "registry",
      "registries",
      "namedRegistries",
      "registryRoutes",
      "pnpmfile",
      "globalPnpmfile",
    ];
    for (const key of keys) {
      const [finding] = workspaceFindings(`${SETTINGS}${key}: x\n`);
      expect(finding).toEqual({
        rule: "boros/dependencies-source",
        where: WORKSPACE_PATH,
        problem: `\`${key}\` changes where packages come from.`,
        fix: "Take it away: this repository takes every package from the registry that the package manager knows.",
      });
    }
    expect(workspaceFindings(`${SETTINGS}"@acme:registry": https://example.test\n`)).toHaveLength(1);
    expect(workspaceFindings(`${SETTINGS}registryNotes: x\npackages: [a]\n`)).toEqual([]);
    expect(workspaceFindings(`${SETTINGS}"@acme:registry-notes": x\n`)).toEqual([]);
  });

  it("give an exact version to every package they put in another's place", () => {
    const [finding] = workspaceFindings(`${SETTINGS}overrides:\n  "a>zod": "^4.6.7"\n  b: 1.0.0\n`);
    expect(finding?.rule).toBe("boros/dependencies-exact");
    expect(finding?.where).toBe(WORKSPACE_PATH);
    expect(finding?.problem).toBe("`a>zod` is asked for as `^4.6.7`.");
  });
});

describe("a file that changes where packages come from", () => {
  it("is refused anywhere in the repository", () => {
    const paths = [
      ".npmrc",
      "packages/kernel/.npmrc",
      ".yarnrc",
      ".yarnrc.yml",
      ".pnpmfile.cjs",
      "a/.pnpmfile.js",
    ];
    const findings = settingsFileFindings([
      ...paths,
      ".pnpmfile.mjs",
      "docs/npmrc.md",
      "my.npmrc",
      ".npmrc.md",
    ]);
    expect(findings.map((finding) => finding.where)).toEqual([...paths, ".pnpmfile.mjs"]);
    expect(findings[0]).toEqual({
      rule: "boros/dependencies-source",
      where: ".npmrc",
      problem: "This file changes where packages come from, or what runs when they are installed.",
      fix: "Take it away: this repository takes every package from the registry, with the settings in pnpm-workspace.yaml, where a person reads them.",
    });
  });
});

describe("the lock", () => {
  it("holds only packages from the registry, each with its integrity alone", () => {
    expect(lockFindings(lockWith(FROM_THE_REGISTRY, FROM_THE_REGISTRY))).toEqual([]);
    const other = [
      "    resolution: {integrity: sha512-AAAA, tarball: https://example.test/one.tgz}\n",
      "    resolution: {tarball: https://example.test/one.tgz}\n",
      "    resolution: {type: git, repo: https://example.test/one.git, commit: abc}\n",
      "    resolution: {directory: ../one, type: directory}\n",
      "    resolution: {}\n",
      "    resolution: {integrity: sha512-AAAA, path: {to: one}}\n",
      "    resolution: {tarball: https://example.test/one.tgz, integrity: sha512-AAAA}\n",
    ];
    const findings = lockFindings(lockWith(FROM_THE_REGISTRY, ...other));
    expect(findings.map((finding) => finding.problem)).toEqual(
      other.map((_, index) => `\`one-${index + 1}@1.0.0\` does not come from the registry.`),
    );
    expect(findings[0]).toMatchObject({
      rule: "boros/dependencies-registry",
      where: LOCK_PATH,
      fix: "Ask for it from the registry, by an exact version: a tarball, a folder or a repository of git is not held to the integrity that the registry publishes.",
    });
  });

  it("is read in each of its documents", () => {
    const second = lockWith("    resolution: {tarball: x}\n");
    expect(lockFindings(`---\n${lockWith(FROM_THE_REGISTRY)}\n---\n${second}`)).toHaveLength(1);
    expect(lockFindings("lockfileVersion: '9.0'\n")).toEqual([]);
  });

  it("is refused when it cannot be read", () => {
    const [broken] = lockFindings("packages: [x\n");
    expect(broken?.rule).toBe("boros/dependencies-unreadable");
    expect(broken?.where).toBe(LOCK_PATH);
    expect(lockFindings("packages:\n  one: 3\n")[0]?.problem).toContain("cannot read the file: [");
    expect(lockFindings("lockfileVersion: '9.0'\nimporters: [x\n")[0]?.problem).toContain(
      "cannot read the file: YAMLParseError",
    );
  });
});
