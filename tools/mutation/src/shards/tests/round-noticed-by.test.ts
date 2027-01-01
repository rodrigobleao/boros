import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Outcome } from "../../runs/outcome.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { makeProject, workspace } from "../../testing/projects.ts";
import {
  addingAll,
  makeBare,
  makeShop,
  namesCode,
  namesTest,
  PRICE,
  PRICE_TEST,
  writeIn,
} from "../../testing/shop.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { tryAll } from "../round.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-round-noticed-by-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let projects = 0;

function nameNewProject(): string {
  return join(folder, `project-${++projects}`);
}

async function tryEveryLine(root: string, code = PRICE): Promise<readonly Outcome[]> {
  const settings = settingsOf(root);
  const patch = addingAll(code, readFileSync(join(root, code), "utf8"));
  const { targets } = offeredIn(root, changedLines(patch), settings);
  const patience = { leastMs: 3_000, times: 4 };
  const ways = { say: () => {}, patience, mostCopies: 2, settings, insideARun: false };
  return (await tryAll(root, targets, ways)).outcomes;
}

function endOfEach(outcomes: readonly Outcome[]): Record<string, unknown> {
  return Object.fromEntries(
    outcomes.map(({ mutant, ...judgement }) => [`${mutant.line} ${mutant.shown}`, judgement]),
  );
}

const FIRST_NAME = '1 the text "name0" emptied';
const SECOND_NAME = '2 the text "name1" emptied';

describe("the test file that a round names for a wrong change", () => {
  it("is the nearest one, or the other one that noticed what the nearest let pass, and none where none noticed", async () => {
    const root = nameNewProject();
    makeShop(root);

    expect(endOfEach(await tryEveryLine(root))).toMatchObject({
      "2 `total > 100` taken as true": { result: "noticed", noticedBy: PRICE_TEST },
      "2 `total > 100` with `>=` for `>`": {
        result: "noticed",
        noticedBy: "packages/shop/src/edge.test.ts",
      },
      '7 the text "Total due:" cut to "due:"': {
        result: "noticed",
        noticedBy: "packages/shop/src/program.test.ts",
      },
    });
  });

  it("is the one that failed, and not one that the runner had no more reason to run", async () => {
    const root = nameNewProject();
    const cutShort = `import { expect, it } from "vitest";
import { NAME1 } from "./price.ts";
it("lets it pass", () => { expect(typeof NAME1).toBe("string"); });
`;
    const others = ["cut-a", "cut-b", "cut-c", "cut-d"].map((name) => [
      `packages/shop/src/${name}.test.ts`,
      cutShort,
    ]);
    makeBare(root, {
      [PRICE]: namesCode(2),
      [PRICE_TEST]: namesTest(1),
      "packages/shop/src/holds.test.ts": `${namesTest(2)}// ${"larger files are run first ".repeat(40)}\n`,
      ...Object.fromEntries(others),
    });

    expect(endOfEach(await tryEveryLine(root))).toEqual({
      [FIRST_NAME]: { result: "noticed", noticedBy: PRICE_TEST },
      [SECOND_NAME]: { result: "noticed", noticedBy: "packages/shop/src/holds.test.ts" },
    });
  });

  it("is named from the root of the project when the runner is started in the folder of the package", async () => {
    const root = nameNewProject();
    const { files, ...rest } = workspace(2);
    const installedWithoutRunnerAtRoot = { "node_modules/.modules.yaml": "" };
    makeProject(root, { ...rest, files: { ...files, ...installedWithoutRunnerAtRoot } });

    expect(endOfEach(await tryEveryLine(root, "packages/cart/src/price.ts"))).toEqual({
      [FIRST_NAME]: { result: "noticed", noticedBy: "packages/cart/src/price.test.ts" },
      [SECOND_NAME]: { result: "noticed", noticedBy: "packages/cart/src/more.test.ts" },
    });
  });

  it("is none when the run was ended for taking too long, and none when the tests let it pass", async () => {
    const root = nameNewProject();
    makeBare(root, {
      [PRICE]: namesCode(2),
      [PRICE_TEST]: `import { it } from "vitest";
import { NAME0, NAME1 } from "./price.ts";
it("never ends without the first name", () => { while (NAME0 === "" && NAME1 !== ""); });
`,
    });

    const ends = endOfEach(await tryEveryLine(root));
    expect(ends).toStrictEqual({
      [FIRST_NAME]: { result: "timed out" },
      [SECOND_NAME]: { result: "unnoticed" },
    });
  });

  it("is none when the runner counted a failed file and named none, and the wrong change is noticed all the same", async () => {
    const root = nameNewProject();
    const runner = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const counts = process.argv.find((word) => word.startsWith("--outputFile.json=")).split("=")[1];
const held = await import(join(process.cwd(), "${PRICE}")).then(({ NAME0 }) => NAME0 === "name0", () => false);
writeFileSync(counts, JSON.stringify({ numFailedTestSuites: held ? 0 : 1 }));
process.exitCode = held ? 0 : 1;
`;
    const files = {
      "package.json":
        '{ "name": "small", "private": true, "type": "module", "workspaces": ["packages/*"] }\n',
      "packages/shop/package.json": '{ "name": "shop", "private": true, "type": "module" }\n',
      "node_modules/vitest/package.json": '{ "name": "vitest", "version": "5.0.0" }\n',
      "node_modules/vitest/vitest.mjs": runner,
      [PRICE]: namesCode(1),
      [PRICE_TEST]: namesTest(1),
    };
    for (const [file, text] of Object.entries(files)) writeIn(root, file, text);

    expect(endOfEach(await tryEveryLine(root))).toStrictEqual({
      [FIRST_NAME]: { result: "noticed", noticedBy: undefined },
    });
  });
});
