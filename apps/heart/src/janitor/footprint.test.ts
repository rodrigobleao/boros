import {
  appendFileSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { CATEGORIES, type Category, diskUsage, measure } from "./footprint";

const KB = 1024;
/** What folders and filesystem rounding may add: far less than one package file. */
const SLACK = 48 * KB;
const PACKAGE_BYTES = 256 * KB;
/** When the store "downloaded" a file: any time with a fraction of a second, as a real write has. */
const DOWNLOADED = 1_700_000_000.123456;

function write(path: string, bytes: number, mtime?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.alloc(bytes, 1));
  if (mtime !== undefined) utimesSync(path, mtime, mtime);
}

/**
 * What pnpm does on APFS: a file of its own inode with the store file's content and mtime (clonefile keeps it; the
 * utimes makes a plain copy, on other filesystems, look the same).
 */
function clone(from: string, to: string, mtime: number): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  utimesSync(to, mtime, mtime);
}

function boros() {
  const root = tempDir("boros-footprint-");
  const dirs = Object.fromEntries(CATEGORIES.map((c) => [c, [join(root, c)]])) as Record<Category, string[]>;
  for (const c of CATEGORIES) mkdirSync(join(root, c), { recursive: true });
  const store = join(root, "stores/app/pnpm");
  const modules = join(root, "worktrees/app/WEB-1/node_modules");
  const stored = join(store, "v10/files/ab/cdef");
  const installed = join(modules, ".pnpm/pkg@1.0.0/node_modules/pkg/index.js");
  write(stored, PACKAGE_BYTES, DOWNLOADED);
  clone(stored, installed, DOWNLOADED);
  const size = async () => (await measure(dirs, new Date(0))).bytes;
  return { root, store, modules, stored, installed, size };
}

describe("disk footprint", () => {
  it("counts a package cloned from the store only in the store", async () => {
    const { size } = boros();

    const bytes = await size();

    expect(bytes.stores).toBeGreaterThanOrEqual(PACKAGE_BYTES);
    expect(bytes.worktrees).toBeLessThan(SLACK);
  });

  it("counts a file hard-linked from the store once, in the store", async () => {
    const { stored, installed, size } = boros();
    rmSync(installed);
    linkSync(stored, installed);

    const bytes = await size();

    expect(bytes.stores).toBeGreaterThanOrEqual(PACKAGE_BYTES);
    expect(bytes.worktrees).toBeLessThan(SLACK);
  });

  it("counts a clone in a temporary folder's node_modules only in the store", async () => {
    const { root, stored, size } = boros();
    clone(stored, join(root, "temp/session/node_modules/pkg/index.js"), DOWNLOADED);

    expect((await size()).temp).toBeLessThan(SLACK);
  });

  it("recognises clones of a store copied without the fractions of its times", async () => {
    const { stored, installed, size } = boros();
    const copied = 1_700_000_000;
    utimesSync(stored, copied, copied);
    utimesSync(installed, copied, copied);

    expect((await size()).worktrees).toBeLessThan(SLACK);
  });

  it("counts every store file, even two that look alike", async () => {
    const { store, size } = boros();
    write(join(store, "v10/files/cd/ef01"), PACKAGE_BYTES, DOWNLOADED);

    expect((await size()).stores).toBeGreaterThanOrEqual(2 * PACKAGE_BYTES);
  });

  it("counts a file written into node_modules after the install", async () => {
    const { modules, size } = boros();
    write(join(modules, ".cache/build.bin"), PACKAGE_BYTES);

    expect((await size()).worktrees).toBeGreaterThanOrEqual(PACKAGE_BYTES);
  });

  it("counts a cloned file changed after the install", async () => {
    const { installed, size } = boros();
    appendFileSync(installed, "patched");

    expect((await size()).worktrees).toBeGreaterThanOrEqual(PACKAGE_BYTES);
  });

  it("counts a package whose store copy was pruned", async () => {
    const { stored, size } = boros();
    rmSync(stored);

    expect((await size()).worktrees).toBeGreaterThanOrEqual(PACKAGE_BYTES);
  });

  it("counts a copy outside node_modules, even one that looks like a store file", async () => {
    const { root, stored, size } = boros();
    clone(stored, join(root, "worktrees/app/WEB-1/assets/copy.bin"), DOWNLOADED);

    expect((await size()).worktrees).toBeGreaterThanOrEqual(PACKAGE_BYTES);
  });

  it("does not take the date a package archive fixes as proof of a clone", async () => {
    const { store, modules, size } = boros();
    const archived = 499_162_500;
    write(join(store, "v10/files/00/aaaa"), PACKAGE_BYTES, archived);
    write(join(modules, "other/index.js"), PACKAGE_BYTES, archived);

    expect((await size()).worktrees).toBeGreaterThanOrEqual(PACKAGE_BYTES);
  });

  it("counts a clone in full when its folder is measured without the store", async () => {
    const { modules } = boros();

    expect(await diskUsage(modules)).toBeGreaterThanOrEqual(PACKAGE_BYTES);
  });
});
