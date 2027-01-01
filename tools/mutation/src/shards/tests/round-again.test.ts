import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { settingsOf } from "../../shared/settings.ts";
import { makeProject, workspace } from "../../testing/projects.ts";
import { makeBare, namesCode, PRICE, PRICE_TEST } from "../../testing/shop.ts";
import { readWrongChangesToTryAgain, tryNamedWrongChangesAgain } from "../round-again.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-round-again-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const HANGS_WITHOUT_EITHER_NAME = `import { it } from "vitest";
import { NAME0, NAME1 } from "./price.ts";
it("never ends without the first name or the second", () => { while (NAME0 === "" || NAME1 === ""); });
`;

let projects = 0;

function tryNamesAgain(refused: readonly number[]) {
  const root = join(folder, `project-${++projects}`);
  makeBare(root, { [PRICE]: namesCode(3), [PRICE_TEST]: HANGS_WITHOUT_EITHER_NAME });
  const refusedLines = refused.map((name) => ({
    path: PRICE,
    line: name + 1,
    wrong: `the text "name${name}" emptied`,
  }));
  return tryNamedWrongChangesAgain(
    root,
    { refusedLines, changedPaths: [PRICE_TEST] },
    {
      say: () => {},
      patience: { leastMs: 3_000, times: 4 },
      mostCopies: 2,
      settings: settingsOf(root),
      insideARun: false,
    },
  );
}

describe("wrong changes made again, some of which are noticed only by a time limit", () => {
  it("cannot be told, since a time limit speaks of a loaded machine", async () => {
    await expect(tryNamesAgain([0, 1])).rejects.toThrow(
      new Error(
        `The tests had to be ended for taking too long, and no test failed, with a wrong change that went unnoticed inside the limits before. That speaks of a loaded machine and not of a test:\n${PRICE}:1 the text "name0" emptied\n${PRICE}:2 the text "name1" emptied`,
      ),
    );
  });

  it("are refused all the same when another one went unnoticed", async () => {
    const outcomes = await tryNamesAgain([0, 2]);
    expect(outcomes.map(({ result }) => result)).toEqual(["timed out", "unnoticed"]);
  });
});

describe("wrong changes made again in a package that has a runner of its own", () => {
  it("are tried with that runner, started where the package says how its tests run", async () => {
    const root = join(folder, "workspace");
    const { files, ...rest } = workspace(2);
    const installedWithoutRunnerAtRoot = { "node_modules/.modules.yaml": "" };
    makeProject(root, { ...rest, files: { ...files, ...installedWithoutRunnerAtRoot } });
    const code = "packages/cart/src/price.ts";
    const outcomes = await tryNamedWrongChangesAgain(
      root,
      {
        refusedLines: [{ path: code, line: 2, wrong: 'the text "name1" emptied' }],
        changedPaths: ["packages/cart/src/more.test.ts"],
      },
      { say: () => {}, mostCopies: 1, settings: settingsOf(root), insideARun: false },
    );
    expect(outcomes).toEqual([
      {
        mutant: expect.objectContaining({ file: code, line: 2 }),
        result: "noticed",
        noticedBy: "packages/cart/src/more.test.ts",
      },
    ]);
  });
});

describe("the variable that names the wrong changes to make again", () => {
  it("is read as the refused lines and the changed paths", () => {
    const asked = { refusedLines: [{ path: PRICE, line: 1, wrong: "x" }], changedPaths: [PRICE_TEST] };
    expect(readWrongChangesToTryAgain(JSON.stringify(asked))).toEqual(asked);
  });

  it.each([
    [
      "it is not set",
      undefined,
      /^--again reads what to try from the variable BOROS_WRONG_CHANGES, and it is not set\.$/,
    ],
    ["it is no JSON", "{", /^The variable BOROS_WRONG_CHANGES does not hold JSON\. SyntaxError: ./],
    [
      "it holds something else",
      '{"changedPaths":[]}',
      /^The variable BOROS_WRONG_CHANGES does not hold the refused lines and the changed paths\.\n[\s\S]*refusedLines/,
    ],
  ])("cannot be read when %s", (_, value, sentence) => {
    expect(() => readWrongChangesToTryAgain(value)).toThrow(sentence);
  });
});
