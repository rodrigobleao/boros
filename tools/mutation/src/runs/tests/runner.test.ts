import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { writeIn } from "../../testing/shop.ts";
import { AT_ROOT, runnerOf } from "../tests.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-runner-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const PROGRAM = "node_modules/vitest/vitest.mjs";

let projects = 0;
/** A new project that holds the given files, each of them empty. */
function project(...files: readonly string[]): string {
  const root = join(folder, `project-${++projects}`);
  for (const file of ["package.json", ...files]) writeIn(root, file, "");
  // Each runner says which version it is, as an installed package does.
  for (const file of files.filter((name) => name.endsWith(PROGRAM))) {
    writeIn(root, join(file, "..", "package.json"), '{ "name": "vitest", "version": "5.1.2" }');
  }
  return root;
}

describe("how the tests of a package are run", () => {
  it("is with the runner of the root, started at the root, in a project that keeps both there", () => {
    const root = project(PROGRAM, "vitest.config.ts", "packages/shop/package.json");
    expect(runnerOf(root, "packages/shop")).toEqual({ folder: "", program: PROGRAM });
    expect(runnerOf(root, "")).toEqual(AT_ROOT);
    expect(AT_ROOT).toEqual({ folder: "", program: PROGRAM });
  });

  it("is with the runner that is installed nearest to the package", () => {
    const root = project(
      PROGRAM,
      `apps/${PROGRAM}`,
      `apps/web/shop/${PROGRAM}`,
      "apps/web/cart/package.json",
    );
    expect(runnerOf(root, "apps/web/shop").program).toBe(`apps/web/shop/${PROGRAM}`);
    expect(runnerOf(root, "apps/web/cart").program).toBe(`apps/${PROGRAM}`);
    expect(runnerOf(root, "apps/web/cart").folder).toBe("");
  });

  it("is started in the nearest folder that tells the runner how to run, whichever of its names the file has", () => {
    const root = project(
      PROGRAM,
      "vitest.config.ts",
      "apps/vite.config.mjs",
      "apps/web/shop/vitest.config.mts",
      "apps/web/cart/package.json",
      "tools/check/vitest.config.json",
      "tools/check/my-vitest.config.ts",
    );
    expect(runnerOf(root, "apps/web/shop")).toEqual({ folder: "apps/web/shop", program: PROGRAM });
    expect(runnerOf(root, "apps/web/cart")).toEqual({ folder: "apps", program: PROGRAM });
    // A file that only looks like one of those tells the runner nothing.
    expect(runnerOf(root, "tools/check")).toEqual({ folder: "", program: PROGRAM });
  });

  it("fails, saying where it looked and what to do, when no runner is installed above the package", () => {
    const root = project("packages/shop/package.json", `packages/cart/${PROGRAM}`);
    expect(() => runnerOf(root, "packages/shop")).toThrow(
      new Error(
        `No vitest is installed for packages/shop: ${PROGRAM} is in none of its folders up to ${root}. This tool runs the tests with vitest, and with no other runner. Install the packages of the project first.`,
      ),
    );
    expect(() => runnerOf(project(), "")).toThrow(/^No vitest is installed for the project: node_modules/);
  });

  it("fails, saying which one is needed, when the runner that is installed is too old", () => {
    const root = project(PROGRAM, `packages/shop/${PROGRAM}`);
    const says = (version: string): void =>
      writeIn(root, "packages/shop/node_modules/vitest/package.json", JSON.stringify({ version }));
    says("4.1.12");
    expect(() => runnerOf(root, "packages/shop")).toThrow(
      new Error(
        "The vitest that is installed for packages/shop is 4.1.12, and this tool runs the tests with vitest 5 or later. An older one does not know how it is told to keep nothing from one run to the next.",
      ),
    );
    // The one of the root is new enough, and so are the ones after it.
    expect(runnerOf(root, "").program).toBe(PROGRAM);
    for (const version of ["5.0.0", "10.2.0"]) {
      says(version);
      expect(runnerOf(root, "packages/shop").program).toBe(`packages/shop/${PROGRAM}`);
    }
  });
});
