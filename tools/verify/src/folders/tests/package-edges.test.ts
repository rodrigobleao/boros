import { describe, expect, it } from "vitest";
import { isManifestOfAPackage, packageEdgeFindings } from "../package-edges.ts";

const manifest = (
  folder: string,
  dependencies: Record<string, string>,
  name = `@boros/${folder.split("/").at(-1)}`,
) => ({
  path: `${folder}/package.json`,
  text: JSON.stringify({ name, dependencies }),
});

const workspace = (version: string) => `workspace:${version}`;

const imports = (path: string, ...specifiers: string[]) =>
  specifiers.map((specifier, index) => ({ path, line: index + 1, specifier }));

describe("the manifest of a package", () => {
  it.each([
    "packages/kernel/package.json",
    "packages/adapters/store-sqlite/package.json",
    "tools/verify/package.json",
  ])("is read at %s", (path) => {
    expect(isManifestOfAPackage(path)).toBe(true);
  });

  it.each([
    "package.json",
    "packages/package.json",
    "packages/adapters/store-sqlite/src/package.json",
    "lint-rules/fixtures/package.json",
    "xpackages/kernel/package.json",
    "packages/kernel/package.jsonx",
  ])("is not read at %s", (path) => {
    expect(isManifestOfAPackage(path)).toBe(false);
  });
});

describe("what a package depends on", () => {
  it("is refused for an adapter that depends on another adapter, with a message that says to go through a port", () => {
    const findings = packageEdgeFindings(
      [manifest("packages/adapters/gates-command", { "@boros/workspace-git": workspace("*") })],
      [],
    );

    expect(findings).toEqual([
      {
        rule: "boros/package-edge",
        where: "packages/adapters/gates-command/package.json",
        problem:
          "It depends on @boros/workspace-git. An adapter knows the application, the kernel, the jobs and its own vendor, and no other adapter.",
        fix: "Reach it through a port of the application, and let packages/cli wire the two.",
      },
    ]);
  });

  it.each([
    ["packages/kernel", ["zod"]],
    ["packages/application", ["@boros/kernel", "zod"]],
    ["packages/jobs", ["@boros/kernel", "zod"]],
    ["packages/api", ["@boros/application", "@boros/kernel", "zod"]],
    [
      "packages/adapters/runtime-claude",
      ["@anthropic-ai/claude-agent-sdk", "@boros/application", "@boros/jobs", "@boros/kernel", "zod"],
    ],
    ["packages/cli", ["@boros/api", "@boros/store-sqlite", "@boros/kernel", "yaml"]],
    ["tools/verify", ["@boros/kernel", "typescript", "yaml", "zod"]],
  ])("is let through for %s when its layer allows it: %s", (folder, dependencies) => {
    const declared = Object.fromEntries(dependencies.map((dependency) => [dependency, "1.0.0"]));

    expect(packageEdgeFindings([manifest(folder, declared)], [])).toEqual([]);
  });

  it.each([
    [
      "packages/kernel",
      "yaml",
      "The kernel knows zod and its own files, and no other package.",
      "Take the value as a parameter, or move the work that needs it to an adapter.",
    ],
    [
      "packages/application",
      "@boros/jobs",
      "The application and the jobs know the kernel and zod, and no other package.",
      "Reach the world through a port of the application, and let an adapter implement it.",
    ],
    [
      "packages/jobs",
      "yaml",
      "The application and the jobs know the kernel and zod, and no other package.",
      "Reach the world through a port of the application, and let an adapter implement it.",
    ],
    [
      "packages/api",
      "@boros/store-sqlite",
      "The API knows the application, the kernel and zod, and no other package.",
      "Call the front of the application, and let packages/cli wire the adapter behind it.",
    ],
    [
      "packages/adapters/notices-webhook",
      "@boros/cli",
      "An adapter knows the application, the kernel, the jobs and its own vendor, and no other adapter.",
      "Reach it through a port of the application, and let packages/cli wire the two.",
    ],
    [
      "tools/mutation",
      "@boros/application",
      "A tool knows the kernel and the other tools, and no other package of boros.",
      "Read the files of the repository instead, as the other tools do.",
    ],
  ])("is refused for %s when it depends on %s", (folder, dependency, knows, fix) => {
    expect(packageEdgeFindings([manifest(folder, { [dependency]: "1.0.0" })], [])).toEqual([
      {
        rule: "boros/package-edge",
        where: `${folder}/package.json`,
        problem: `It depends on ${dependency}. ${knows}`,
        fix,
      },
    ]);
  });

  it("is let through for a tool that depends on another tool, and refused when that name is no tool's", () => {
    const sweep = manifest("tools/sweep", { "@boros/verify": workspace("*") });
    const adapterNamedLikeATool = manifest("packages/adapters/verify", {}, "@boros/verify");

    expect(packageEdgeFindings([manifest("tools/verify", {}), sweep], [])).toEqual([]);
    expect(packageEdgeFindings([adapterNamedLikeATool, sweep], [])).toEqual([
      expect.objectContaining({
        where: "tools/sweep/package.json",
        problem: expect.stringContaining("@boros/verify"),
      }),
    ]);
  });

  it.each(["devDependencies", "peerDependencies", "optionalDependencies"])(
    "is read in the %s too, by the names only, whatever stands for the versions",
    (field) => {
      const text = JSON.stringify({ name: "@boros/kernel", [field]: { yaml: 2 } });

      expect(packageEdgeFindings([{ path: "packages/kernel/package.json", text }], [])).toHaveLength(1);
    },
  );

  it("is refused for a package of no layer, which the table must be given", () => {
    expect(packageEdgeFindings([manifest("packages/web", {})], [])).toEqual([
      {
        rule: "boros/package-edge",
        where: "packages/web/package.json",
        problem: "packages/web is a package of no layer, so nothing says what it may depend on.",
        fix: "Put the package in a folder of a layer: packages/adapters/<name> for an adapter, tools/<name> for a tool. A new layer is added to the table of tools/verify/src/folders/package-edges.ts.",
      },
    ]);
  });

  it.each([
    "packages/kernel-extra",
    "packages/applications",
    "packages/apis",
    "packages/adapters/a/b",
    "vendor/packages/kernel",
    "vendor/packages/jobs",
    "vendor/packages/api",
    "vendor/packages/adapters/a",
    "vendor/tools/a",
    "tools/a/b",
  ])("is held to no layer by a folder that only looks like one: %s", (folder) => {
    expect(packageEdgeFindings([manifest(folder, {})], [])[0]?.problem).toBe(
      `${folder} is a package of no layer, so nothing says what it may depend on.`,
    );
  });
});

describe("what a file of a package imports", () => {
  const kernel = manifest("packages/kernel", { zod: "4.6.7" });
  const adapter = manifest("packages/adapters/store-sqlite", { "@boros/application": workspace("*") });
  const fileOfTheKernel = "packages/kernel/src/ids.ts";

  it("is let through when it is a file, a module of node, the package itself or a declared package", () => {
    const findings = packageEdgeFindings(
      [kernel, adapter],
      [
        ...imports(
          "packages/kernel/src/ids.ts",
          "./ids.ts",
          "../plan/risk.ts",
          "node:path",
          "zod",
          "@boros/kernel",
        ),
        ...imports(
          "packages/adapters/store-sqlite/src/store.ts",
          "@boros/application",
          "@boros/application/ports",
        ),
      ],
    );

    expect(findings).toEqual([]);
  });

  it("is refused when the package does not declare it, with the line and the fix, a dot inside or not", () => {
    const findings = packageEdgeFindings([kernel], imports(fileOfTheKernel, "zod", "yaml/./util"));

    expect(findings).toEqual([
      {
        rule: "boros/package-edge",
        where: "packages/kernel/src/ids.ts:2",
        problem: "It imports yaml, which packages/kernel/package.json does not declare.",
        fix: "Declare it in the dependencies of the package when its layer may depend on it, or reach it through a port of the application.",
      },
    ]);
  });

  it("is named by its scope and its name when it is scoped", () => {
    const findings = packageEdgeFindings([kernel], imports(fileOfTheKernel, "@anthropic-ai/sdk/lib"));

    expect(findings[0]?.problem).toBe(
      "It imports @anthropic-ai/sdk, which packages/kernel/package.json does not declare.",
    );
  });

  it("lets the two test tools of the root through in a test and in a testing folder, and nowhere else", () => {
    const findings = packageEdgeFindings(
      [kernel],
      [
        ...imports("packages/kernel/src/ids.test.ts", "vitest", "fast-check"),
        ...imports("packages/kernel/src/testing/arbitraries.ts", "fast-check", "vitest"),
        ...imports("packages/kernel/src/ids.ts", "vitest", "fast-check"),
      ],
    );

    expect(findings.map((finding) => finding.where)).toEqual([
      "packages/kernel/src/ids.ts:1",
      "packages/kernel/src/ids.ts:2",
    ]);
  });

  it.each([
    "@boros/application/testing",
    "@boros/application/testing/suites",
    "./testing/index.ts",
    "../testing",
    "./ids.test.ts",
    "./ids.test",
  ])("is refused when it is %s, made for tests, and the file is not a test", (specifier) => {
    const findings = packageEdgeFindings(
      [adapter],
      imports("packages/adapters/store-sqlite/src/store.ts", specifier),
    );

    expect(findings).toEqual([
      {
        rule: "boros/package-edge",
        where: "packages/adapters/store-sqlite/src/store.ts:1",
        problem: `It imports ${specifier}, which is made for tests, and it is not a test.`,
        fix: "Import what the code needs from the entry of the package, or move the import into a test or a testing folder.",
      },
    ]);
  });

  it.each([
    ["a test", "packages/adapters/store-sqlite/src/store.test.ts"],
    ["a file of a testing folder", "packages/adapters/store-sqlite/src/testing/index.ts"],
  ])("is let through when it is made for tests and the file is %s", (_what, path) => {
    expect(packageEdgeFindings([adapter], imports(path, "@boros/application/testing"))).toEqual([]);
  });

  it.each(["./testing-of-names.ts", "@boros/application/attesting", "./ids.tests.ts"])(
    "is not taken for an entry made for tests when it only has the word: %s",
    (specifier) => {
      const findings = packageEdgeFindings(
        [adapter],
        imports("packages/adapters/store-sqlite/src/store.ts", specifier),
      );

      expect(findings.map((finding) => finding.problem)).not.toContain(
        `It imports ${specifier}, which is made for tests, and it is not a test.`,
      );
    },
  );

  it("is read against the package that holds the file, and not one whose name starts the same", () => {
    const findings = packageEdgeFindings(
      [kernel, manifest("packages/kernel-extra", { yaml: "2.9.1" })],
      [...imports("packages/kernel-extra/src/a.ts", "yaml"), ...imports("packages/kernel/src/a.ts", "yaml")],
    );

    expect(findings.map((finding) => finding.where)).toEqual([
      "packages/kernel-extra/package.json",
      "packages/kernel/src/a.ts:1",
    ]);
  });

  it("is not read for a file outside every package", () => {
    expect(packageEdgeFindings([kernel], imports("vitest.config.ts", "vitest/config"))).toEqual([]);
  });
});
