import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Round } from "../../runs/outcome.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { makeServedShop, SERVED_CODE, SERVED_TEST } from "../../testing/served.ts";
import { addingAll, PRICE, PRICE_TEST } from "../../testing/shop.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { tryAll } from "../round.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-round-in-a-run-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const TILL = "packages/till/src/till.ts";

let shops = 0;

async function roundOf(insideARun: boolean, files: Readonly<Record<string, string>>, tried = [PRICE]) {
  const root = join(folder, `shop-${++shops}`);
  const starts = join(folder, `starts-${shops}`);
  makeServedShop(root, starts, files);
  const settings = settingsOf(root);
  const patch = tried.map((file) => addingAll(file, readFileSync(join(root, file), "utf8"))).join("");
  const { targets } = offeredIn(root, changedLines(patch), settings);
  const said: string[] = [];
  const round = await tryAll(root, targets, {
    say: (line) => said.push(line),
    patience: { leastMs: 5_000, times: 4 },
    mostCopies: 2,
    settings,
    insideARun,
  });
  return { round, said, startedServedTest: existsSync(starts) };
}

function resultsOf(round: Round): [string, string][] {
  return round.outcomes
    .map(({ mutant, result }): [string, string] => [`${mutant.file}:${mutant.line}`, result])
    .sort(([one], [other]) => one.localeCompare(other));
}

describe("a round over a project that names test files as unable to pass inside a run", () => {
  const LOOSE = 'export function loose(): string {\n  return "loose";\n}\n';
  const files = {
    [PRICE]: `${SERVED_CODE}${LOOSE}`,
    [PRICE_TEST]: `import { expect, it } from "vitest";
import { loose, shown } from "./price.ts";
it("shows", () => { expect(shown()).toBe("shown"); });
it("runs the loose one and holds nothing of it", () => { expect(typeof loose()).toBe("string"); });
`,
    "packages/till/package.json": '{ "name": "till", "private": true, "type": "module" }\n',
    [TILL]: 'export function till(): string {\n  return "till";\n}\n',
  };

  it("never starts them inside a run, and tells apart what only they could judge in their own package", async () => {
    const { round, said, startedServedTest } = await roundOf(true, files, [PRICE, TILL]);
    expect(startedServedTest).toBe(false);
    expect(round.notRun).toEqual([SERVED_TEST]);
    expect(round.failing).toEqual([]);
    expect(resultsOf(round)).toEqual([
      [`${PRICE}:2`, "noticed"],
      [`${PRICE}:5`, "unjudged"],
      [`${PRICE}:8`, "unnoticed"],
      [`${TILL}:2`, "unreached"],
    ]);
    expect(said.filter((line) => line.startsWith("Not noticed: ")).sort()).toEqual([
      `Not noticed: ${PRICE}:8 the text "loose" emptied`,
      `Not noticed: ${TILL}:2 the text "till" emptied`,
    ]);
  });

  it("runs them like any other outside a run, and leaves out nothing", async () => {
    const { round, startedServedTest } = await roundOf(false, files, [PRICE, TILL]);
    expect(startedServedTest).toBe(true);
    expect(round.notRun).toEqual([]);
    expect(resultsOf(round)).toEqual([
      [`${PRICE}:2`, "noticed"],
      [`${PRICE}:5`, "noticed"],
      [`${PRICE}:8`, "noticed"],
      [`${TILL}:2`, "unreached"],
    ]);
  });
});

describe("a file broken at its top inside a run, when the tests that run here pass all the same", () => {
  const LAZY = `import { expect, it } from "vitest";
it("loads the file, whatever happens", async () => {
  expect(await import("./price.ts").catch(() => "broken")).toBeDefined();
});
`;

  it("is not held against a file whose every wrong change is left to the tests not run", async () => {
    const { round, said } = await roundOf(true, { [PRICE_TEST]: LAZY });
    expect(round.unheld).toEqual([]);
    expect(said.filter((line) => line.startsWith("No test fails"))).toEqual([]);
    expect(resultsOf(round)).toEqual([
      [`${PRICE}:2`, "unjudged"],
      [`${PRICE}:5`, "unjudged"],
    ]);
  });

  it("refuses the wrong changes that those tests run, and leaves the others to the tests not run", async () => {
    const code = `${SERVED_CODE}export const NAME = "name";\n`;
    const { round } = await roundOf(true, { [PRICE]: code, [PRICE_TEST]: LAZY });
    expect(round.unheld).toEqual([PRICE]);
    expect(resultsOf(round)).toEqual([
      [`${PRICE}:2`, "unjudged"],
      [`${PRICE}:5`, "unjudged"],
      [`${PRICE}:7`, "unheld"],
    ]);
  });
});
