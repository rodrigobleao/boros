import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { copyTree, packageOf, testFilesIn } from "./tree.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-tree-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A small repository of two packages, as a package manager leaves it: installed packages are links. */
const root = join(folder, "root");
function write(path: string, text = ""): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}
write("package.json", "{}");
write("README.md", "A shop.\n");
write(".git/HEAD", "ref: refs/heads/main\n");
write("node_modules/.store/zod/index.js", "export const zod = 1;\n");
write("packages/shop/package.json", "{}");
write("packages/shop/src/price.ts", "export const price = 10;\n");
write("packages/shop/src/price.test.ts");
write("packages/shop/src/deep/total.test.ts");
write("packages/shop/src/testing/fixtures.ts");
write("packages/shop/src/testing/fixtures.test.ts");
write("packages/shop/src/not-a-test.ts");
write("packages/adapters/store/package.json", "{}");
write("packages/adapters/store/src/store.test.ts");
write("loose/src/file.ts");
mkdirSync(join(root, "packages/shop/node_modules/@shop"), { recursive: true });
symlinkSync("../../../adapters/store", join(root, "packages/shop/node_modules/@shop/store"));
symlinkSync("../../../node_modules/.store/zod", join(root, "packages/shop/node_modules/zod"));
write("packages/shop/node_modules/.bin/tool.test.ts");

describe("a copy of a repository to try changes in", () => {
  const copy = join(folder, "copy");
  copyTree(root, copy);

  it("holds the files of the repository, and not its history", () => {
    expect(readFileSync(join(copy, "README.md"), "utf8")).toBe("A shop.\n");
    expect(readFileSync(join(copy, "packages/shop/src/price.ts"), "utf8")).toBe("export const price = 10;\n");
    expect(existsSync(join(copy, ".git"))).toBe(false);
  });

  it("is its own: what is written in it leaves the repository as it was", () => {
    writeFileSync(join(copy, "packages/shop/src/price.ts"), "export const price = 99;\n");
    expect(readFileSync(join(root, "packages/shop/src/price.ts"), "utf8")).toBe("export const price = 10;\n");
  });

  it("borrows the packages that are installed at the root through a link, and copies none of them", () => {
    expect(lstatSync(join(copy, "node_modules")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(copy, "node_modules"))).toBe(join(root, "node_modules"));
    expect(readFileSync(join(copy, "node_modules/.store/zod/index.js"), "utf8")).toBe(
      "export const zod = 1;\n",
    );
  });

  it("keeps the links of each package as they are, so the one to another package leads to the copy of it", () => {
    const linked = join(copy, "packages/shop/node_modules/@shop/store");
    expect(readlinkSync(linked)).toBe("../../../adapters/store");
    writeFileSync(join(copy, "packages/adapters/store/src/only-in-the-copy.ts"), "");
    expect(existsSync(join(linked, "src/only-in-the-copy.ts"))).toBe(true);
    expect(existsSync(join(root, "packages/adapters/store/src/only-in-the-copy.ts"))).toBe(false);
    expect(readFileSync(join(copy, "packages/shop/node_modules/zod/index.js"), "utf8")).toBe(
      "export const zod = 1;\n",
    );
  });
});

describe("a copy of a repository that holds nothing but installed packages", () => {
  it("is a folder with the link to them", () => {
    const bare = join(folder, "bare");
    mkdirSync(join(bare, "node_modules"), { recursive: true });
    const copy = join(folder, "copy-of-bare");
    copyTree(bare, copy);
    expect(readlinkSync(join(copy, "node_modules"))).toBe(join(bare, "node_modules"));
  });
});

describe("the package of a file", () => {
  it("is the nearest folder above it that has a package file", () => {
    expect(packageOf(root, "packages/shop/src/price.ts")).toBe("packages/shop");
    expect(packageOf(root, "packages/shop/src/deep/total.test.ts")).toBe("packages/shop");
    expect(packageOf(root, "packages/adapters/store/src/store.test.ts")).toBe("packages/adapters/store");
  });

  it("is the root, said as nothing, for a file that is in no package", () => {
    expect(packageOf(root, "loose/src/file.ts")).toBe("");
    expect(packageOf(root, "README.md")).toBe("");
  });
});

describe("the test files of a package", () => {
  it("are every file named as a test under its folder, in the order of their names, and none of what is installed", () => {
    expect(testFilesIn(root, "packages/shop")).toEqual([
      "packages/shop/src/deep/total.test.ts",
      "packages/shop/src/price.test.ts",
      "packages/shop/src/testing/fixtures.test.ts",
    ]);
    expect(testFilesIn(root, "packages/adapters/store")).toEqual([
      "packages/adapters/store/src/store.test.ts",
    ]);
    expect(testFilesIn(root, "loose")).toEqual([]);
  });
});
