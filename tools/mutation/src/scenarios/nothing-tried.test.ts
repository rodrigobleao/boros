import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { SEED_GIVEN } from "../testing/found.ts";
import {
  addingAll,
  makeBare,
  makeShop,
  namesCode,
  namesTest,
  PRICE,
  PRICE_CODE,
  PRICE_TEST,
} from "../testing/shop.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-nothing-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const root = join(folder, "shop");
makeShop(root);

function mutationOf(patchText: string, where = root) {
  const patch = join(folder, "change.patch");
  writeFileSync(patch, patchText);
  const { BOROS_PATCH: _, ...env } = process.env;
  const ended = spawnSync(process.execPath, [CLI, "--root", where, "--patch", patch, "--copies", "1"], {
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

describe("a change whose every line the proof of a sweep covers", () => {
  it("tries nothing, and says how many changed lines it left out for that", () => {
    const before = `// The price.\n${PRICE_CODE.replace("return false;", "return false; // or not")}`;
    const removed = before.split("\n").slice(0, -1);
    const added = PRICE_CODE.split("\n").slice(0, -1);
    const patch = [
      `--- a/${PRICE}`,
      `+++ b/${PRICE}`,
      `@@ -1,${removed.length} +1,${added.length} @@`,
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
      "",
    ].join("\n");
    expect(mutationOf(patch)).toEqual({
      status: 0,
      printed: `Mutation: changed lines left out, since the proof of the sweep covers them: ${added.length}.\nMutation: the change has no line of code to make a wrong change to.\n`,
      complained: "",
    });
  });
});

describe("a line that says no test can see it go wrong and names no kind", () => {
  it("is tried like any other, and refuses the work, saying which kinds there are", () => {
    const code = `// unobservable: only the types need it\n${namesCode(1)}`;
    const named = join(folder, "named");
    makeBare(named, { [PRICE]: code, [PRICE_TEST]: namesTest(1) });
    const { status, printed } = mutationOf(addingAll(PRICE, code), named);
    expect(printed.slice(printed.indexOf("Lines that say")).trimEnd().split("\n")).toEqual([
      "Lines that say no test can see them go wrong and name no kind of line, and were tried:",
      `${PRICE}:2 only the types need it`,
      "",
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one.",
      SEED_GIVEN,
      "The work is refused: 1 line says that no test can see the line below go wrong, and not which kind of line that is. Say which kind of line each is, as `// unobservable: <kind>: <reason>`: quiet, encoding, duration, order, fence. A line that is there for the compiler is none of them: make the type say what is true and delete the line.",
      "The mutation gate refused these lines of the change:",
      `${PRICE}:2 says that no test can see it go wrong, and names no kind of line: only the types need it`,
    ]);
    expect(status).toBe(1);
  });
});
