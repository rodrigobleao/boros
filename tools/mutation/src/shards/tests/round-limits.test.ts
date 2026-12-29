import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Patience } from "../../runs/limits.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { addingAll, makeBare, namesCode, namesTest, PRICE, PRICE_TEST } from "../../testing/shop.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { tryAll } from "../round.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-round-limits-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let projects = 0;

async function resultsOfRound(tests: Readonly<Record<string, string>>, patience: Patience) {
  const root = join(folder, `project-${++projects}`);
  makeBare(root, { [PRICE]: namesCode(2), [PRICE_TEST]: namesTest(1), ...tests });
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(addingAll(PRICE, namesCode(2))), settings);
  const ways = { say: () => {}, patience, mostCopies: 2, settings, insideARun: false };
  const { outcomes } = await tryAll(root, targets, ways);
  return Object.fromEntries(outcomes.map(({ mutant, result }) => [mutant.shown, result]));
}

const HELD_BY_THE_NEAREST = 'the text "name0" emptied';
const LEFT_TO_THE_OTHERS = 'the text "name1" emptied';

function besideThePrice(name: string): string {
  return `packages/shop/src/${name}.test.ts`;
}

const LETS_IT_THROUGH = `import { expect, it } from "vitest";
import { NAME1 } from "./price.ts";
it("holds nothing of the name", () => { expect(typeof NAME1).toBe("string"); });
`;

function goesOnFor({ asItIsMs, wrongMs, times }: { asItIsMs: number; wrongMs: number; times: string }) {
  return `import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { NAME1 } from "./price.ts";
const msOfClock = () => Number(process.hrtime.bigint()) / 1e6;
const began = msOfClock();
while (msOfClock() - began <= (NAME1 === "" ? ${wrongMs} : ${asItIsMs}));
if (NAME1 === "") appendFileSync(${JSON.stringify(times)}, began + "\\n" + msOfClock() + "\\n");
it("holds nothing of the name", () => {});
`;
}

function msFromFirstToLast(times: string): number {
  if (!existsSync(times)) return 0;
  const told = readFileSync(times, "utf8").trimEnd().split("\n").map(Number);
  return Math.max(...told) - Math.min(...told);
}

describe("a round, on a wrong change that the nearest test file lets through", () => {
  it("is told by time when one of the other files hangs", async () => {
    const hangs = `import { it } from "vitest";
import { NAME1 } from "./price.ts";
it("never ends without the name", () => { while (NAME1 === ""); });
`;
    const others = {
      [besideThePrice("hangs")]: hangs,
      [besideThePrice("one")]: LETS_IT_THROUGH,
      [besideThePrice("two")]: LETS_IT_THROUGH,
    };
    expect(await resultsOfRound(others, { leastMs: 3_000, times: 4 })).toEqual({
      [HELD_BY_THE_NEAREST]: "noticed",
      [LEFT_TO_THE_OTHERS]: "timed out",
    });
  });

  it("ends none of many files that pass and together take longer than the limit of any one", async () => {
    const leastMs = 5_000;
    const times = join(folder, "times-of-many");
    const quarter = goesOnFor({ asItIsMs: 0, wrongMs: leastMs / 4, times });
    const names = Array.from({ length: 9 }, (_, index) => besideThePrice(`quarter-${index}`));
    const others = Object.fromEntries(names.map((name) => [name, quarter]));

    expect(await resultsOfRound(others, { leastMs, times: 0 })).toEqual({
      [HELD_BY_THE_NEAREST]: "noticed",
      [LEFT_TO_THE_OTHERS]: "unnoticed",
    });
    expect(msFromFirstToLast(times)).toBeGreaterThan(leastMs);
  });

  it("lets a slow file go on past the least time while it is under its own limit", async () => {
    const leastMs = 3_000;
    const times = join(folder, "times-of-slow");
    const others = {
      [besideThePrice("quick")]: LETS_IT_THROUGH,
      [besideThePrice("slow")]: goesOnFor({ asItIsMs: 1_000, wrongMs: leastMs + 200, times }),
    };
    expect(await resultsOfRound(others, { leastMs, times: 4 })).toEqual({
      [HELD_BY_THE_NEAREST]: "noticed",
      [LEFT_TO_THE_OTHERS]: "unnoticed",
    });
    expect(msFromFirstToLast(times)).toBeGreaterThan(leastMs);
  });
});
