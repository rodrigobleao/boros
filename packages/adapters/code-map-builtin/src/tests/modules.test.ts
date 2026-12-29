import { describe, expect, it } from "vitest";
import { type FileFacts, modulesOf } from "../modules.ts";

const file = (path: string, lines = 1, ...names: string[]): FileFacts => ({ path, lines, names });

/** The modules of a project as lines of text: each module, and its files under it. */
function shown(paths: readonly string[]): string[] {
  return modulesOf(paths.map((path) => file(path))).flatMap((module) => [
    module.name,
    ...module.files.map((one) => `  ${one.path}`),
  ]);
}

describe("the modules of a project", () => {
  it("are its top folders when it has no package inside, with the files of the top in a module of their own", () => {
    expect(
      shown(["README.md", "src/main.ts", "src/routes/books.ts", "test/main.test.ts", "LICENSE"]),
    ).toEqual([
      "./",
      "  LICENSE",
      "  README.md",
      "src/",
      "  main.ts",
      "  routes/books.ts",
      "test/",
      "  main.test.ts",
    ]);
  });

  it("are its packages, wherever they are, and the top folders of what is in no package", () => {
    const paths = [
      "package.json",
      "docs/charter.md",
      "packages/kernel/package.json",
      "packages/kernel/src/plan/risk.ts",
      "packages/adapters/store-sqlite/package.json",
      "packages/adapters/store-sqlite/src/index.ts",
      "packages/notes.md",
      "tools/container/Dockerfile",
      "tools/verify/package.json",
      "tools/verify/src/cli.ts",
    ];
    expect(shown(paths)).toEqual([
      "./",
      "  package.json",
      "docs/",
      "  charter.md",
      "packages/",
      "  notes.md",
      "packages/adapters/store-sqlite/",
      "  package.json",
      "  src/index.ts",
      "packages/kernel/",
      "  package.json",
      "  src/plan/risk.ts",
      "tools/",
      "  container/Dockerfile",
      "tools/verify/",
      "  package.json",
      "  src/cli.ts",
    ]);
  });

  it.each(["package.json", "pyproject.toml", "Cargo.toml", "go.mod"])(
    "take a folder that holds a %s for a package",
    (manifest) => {
      expect(shown([`libs/shelf/${manifest}`, "libs/shelf/src/shelf.code", "libs/notes.md"])).toEqual([
        "libs/",
        "  notes.md",
        "libs/shelf/",
        `  ${manifest}`,
        "  src/shelf.code",
      ]);
    },
  );

  it("do not take a folder for a package because of a file that is only named like one", () => {
    expect(
      shown(["libs/shelf/package.json.md", "libs/shelf/old-package.json", "libs/shelf/main.ts"]),
    ).toEqual(["libs/", "  shelf/main.ts", "  shelf/old-package.json", "  shelf/package.json.md"]);
  });

  it("give a file to the nearest package above it", () => {
    const paths = [
      "apps/shop/package.json",
      "apps/shop/fixtures/demo/package.json",
      "apps/shop/fixtures/demo/a.ts",
    ];
    expect(shown(paths)).toEqual([
      "apps/shop/",
      "  package.json",
      "apps/shop/fixtures/demo/",
      "  a.ts",
      "  package.json",
    ]);
  });

  it("do not mistake a folder for the package whose name it starts with", () => {
    expect(shown(["lib/package.json", "lib/a.ts", "lib2/b.ts", "library.md"])).toEqual([
      "./",
      "  library.md",
      "lib/",
      "  a.ts",
      "  package.json",
      "lib2/",
      "  b.ts",
    ]);
  });

  it("come in the order of the characters of their names, and so do their files, whatever order they were given in", () => {
    const paths = [
      "b/z.ts",
      "a/y.ts",
      "README.md",
      "a/B.ts",
      "b/a.ts",
      "a/x/c.ts",
      ".github/ci.yml",
      "Zed.md",
    ];
    const sorted = [
      "./",
      "  README.md",
      "  Zed.md",
      ".github/",
      "  ci.yml",
      "a/",
      "  B.ts",
      "  x/c.ts",
      "  y.ts",
      "b/",
      "  a.ts",
      "  z.ts",
    ];
    expect(shown(paths)).toEqual(sorted);
    expect(shown([...paths].reverse())).toEqual(sorted);
    expect(shown([...paths].sort())).toEqual(sorted);
  });

  it("keep what is known of each file, and name it from the folder of its module", () => {
    const files = [
      file("packages/api/src/index.ts", 12, "App", "start"),
      file("packages/api/package.json", 9),
    ];
    expect(modulesOf(files)).toEqual([
      {
        name: "packages/api/",
        files: [
          { path: "package.json", lines: 9, names: [] },
          { path: "src/index.ts", lines: 12, names: ["App", "start"] },
        ],
      },
    ]);
  });

  it("hold a file once when it is given twice", () => {
    expect(shown(["src/a.ts", "src/a.ts"])).toEqual(["src/", "  a.ts"]);
  });

  it("are none for a project with no files", () => {
    expect(modulesOf([])).toEqual([]);
  });
});
