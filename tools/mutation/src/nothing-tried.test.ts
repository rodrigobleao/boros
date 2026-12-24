import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { addingAll, makeShop, PRICE } from "./testing/shop.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-nothing-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const root = join(folder, "shop");
makeShop(root);

/** Runs the tool as the program it is on a patch, and answers how it ended and what it printed. */
function mutationOf(patchText: string) {
  const patch = join(folder, "change.patch");
  writeFileSync(patch, patchText);
  const { BOROS_PATCH: _, ...env } = process.env;
  const ended = spawnSync(process.execPath, [CLI, "--root", root, "--patch", patch], {
    env,
    encoding: "utf8",
  });
  return { status: ended.status, printed: ended.stdout, complained: ended.stderr };
}

describe("a change that the tool tries nothing of", () => {
  it("passes when it touches tests and no code, and says so for its reviewer", () => {
    const patch = addingAll("README.md", "A shop.\n") + addingAll("packages/shop/src/price.test.ts", "x\n");
    expect(mutationOf(patch)).toEqual({
      status: 0,
      printed:
        "Mutation: this change touches 1 test file and no code: nothing was tried. Whether a test was weakened is for whoever reviews it.\n",
      complained: "",
    });
  });

  it("passes when it only takes lines of code out, and says so for its reviewer", () => {
    const patch = `--- a/${PRICE}\n+++ b/${PRICE}\n@@ -1,4 +1,2 @@\n export function shipsFree(total: number): boolean {\n-  if (total > 100) return true;\n-  return false;\n }\n`;
    expect(mutationOf(patch)).toEqual({
      status: 0,
      printed:
        "Mutation: this change removes 2 lines of code and adds none: nothing was tried. What was taken away is for whoever reviews it.\n",
      complained: "",
    });
  });
});
