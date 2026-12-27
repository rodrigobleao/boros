import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { SEED_VARIABLE } from "../constants.ts";
import { HERE, makeBare, namesCode, PRICE, PRICE_TEST } from "./shop.ts";

const COUNT_OF_NAMES = 10;

export const CODE_OF_NAMES = namesCode(COUNT_OF_NAMES);

const VITEST_FILES_OF_THIS_REPOSITORY = ["vitest.config.ts", "vitest.seed.ts"];

function readVitestFilesOfThisRepository(): Record<string, string> {
  return Object.fromEntries(
    VITEST_FILES_OF_THIS_REPOSITORY.map((file) => [file, readFileSync(join(HERE, file), "utf8")]),
  );
}

function drawingTest(drawnFile: string, body: string): string {
  return `import { appendFileSync } from "node:fs";
import * as fc from "fast-check";
import { expect, it } from "vitest";
const looks = fc.array(fc.boolean(), { minLength: 64, maxLength: 64 });
function tellDrawn(by, drawn) {
  const told = { by, given: process.env.${SEED_VARIABLE} ?? "nothing", drawn: drawn.map(Number).join("") };
  appendFileSync(${JSON.stringify(drawnFile)}, JSON.stringify(told) + "\\n");
}
${body}`;
}

const HOLDS_THE_NAMES_IT_LOOKS_AT = `it("names a seed of its own", async () => {
  await fc.assert(fc.property(looks, (drawn) => tellDrawn("own seed", drawn)), { seed: 7, numRuns: 1 });
});
it("holds the names it looks at, about half of them", async () => {
  const holdsNames = fc.asyncProperty(looks, async (drawn) => {
    tellDrawn("no seed", drawn);
    const names = Object.values(await import("./price.ts"));
    const isLookedAt = (_, place) => drawn[place];
    const right = Array.from({ length: ${COUNT_OF_NAMES} }, (_, place) => "name" + place);
    expect(names.filter(isLookedAt)).toEqual(right.filter(isLookedAt));
  });
  await fc.assert(holdsNames, { numRuns: 1, endOnFailure: true });
});
`;

const DRAWS_AS_OFTEN_AS_THE_SETTINGS_SAY = `it("draws", async () => {
  await fc.assert(fc.property(looks, (drawn) => tellDrawn("no seed", drawn)));
});
`;

const VITEST_FILES_WITH_SETTINGS_OF_THE_PROJECT: Readonly<Record<string, string>> = {
  "vitest.config.ts": `import { mergeConfig } from "vitest/config";
import config from "./vitest.of-this-repository.ts";
const inTurn = { setupFiles: ["./settings.ts"], sequence: { setupFiles: "list" } };
export default mergeConfig({ test: inTurn }, config);
`,
  "settings.ts": `import * as fc from "fast-check";
fc.configureGlobal({ numRuns: 3 });
`,
};

const DrawnSchema = z.object({ by: z.string(), given: z.string(), drawn: z.string() }).readonly();

export type Drawn = z.infer<typeof DrawnSchema>;

export type DrawingProject = {
  readonly root: string;
  readonly takeDrawn: () => Drawn[];
};

function makeDrawingProject(
  root: string,
  body: string,
  vitestFiles: Readonly<Record<string, string>>,
): DrawingProject {
  const drawnFile = `${root}-drawn`;
  writeFileSync(drawnFile, "");
  makeBare(root, { ...vitestFiles, [PRICE]: CODE_OF_NAMES, [PRICE_TEST]: drawingTest(drawnFile, body) });
  const takeDrawn = (): Drawn[] => {
    const lines = readFileSync(drawnFile, "utf8").split("\n").filter(Boolean);
    writeFileSync(drawnFile, "");
    return lines.map((line) => DrawnSchema.parse(JSON.parse(line)));
  };
  return { root, takeDrawn };
}

export function makeProjectHoldingSomeNames(root: string): DrawingProject {
  return makeDrawingProject(root, HOLDS_THE_NAMES_IT_LOOKS_AT, readVitestFilesOfThisRepository());
}

export function makeProjectWithOwnSettings(root: string): DrawingProject {
  const { "vitest.config.ts": config = "", ...others } = readVitestFilesOfThisRepository();
  return makeDrawingProject(root, DRAWS_AS_OFTEN_AS_THE_SETTINGS_SAY, {
    ...others,
    ...VITEST_FILES_WITH_SETTINGS_OF_THE_PROJECT,
    "vitest.of-this-repository.ts": config,
  });
}

export function runVitestByHand({ root, takeDrawn }: DrawingProject) {
  const vitest = join(root, "node_modules", "vitest", "vitest.mjs");
  const ended = spawnSync(process.execPath, [vitest, "run"], { cwd: root, encoding: "utf8" });
  return { status: ended.status, printed: `${ended.stdout}${ended.stderr}`, drawn: takeDrawn() };
}
