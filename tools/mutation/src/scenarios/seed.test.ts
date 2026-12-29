import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SEED_OF_EVERY_TEST_RUN, SEED_VARIABLE } from "../constants.ts";
import { findTestsOfChange, prepareRound } from "../preparation/preparation.ts";
import { tryAll } from "../shards/round.ts";
import { type Shard, targetsAskedOfShard } from "../shards/shard.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import {
  CODE_OF_NAMES,
  type DrawingProject,
  type Drawn,
  makeProjectHoldingSomeNames,
  makeProjectWithOwnSettings,
  runVitestByHand,
} from "../testing/drawing.ts";
import { SEED_GIVEN } from "../testing/found.ts";
import { runMutationTool } from "../testing/mutation-tool.ts";
import { addingAll, PRICE } from "../testing/shop.ts";
import { offeredIn } from "../verdict/offer.ts";

const SLOW_MS = 240_000;
vi.setConfig({ testTimeout: SLOW_MS, hookTimeout: SLOW_MS });

const folder = mkdtempSync(join(tmpdir(), "boros-seed-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
});

const WAYS = { say: () => {}, mostCopies: 2 };
const SEED_OF_THE_GATE = String(SEED_OF_EVERY_TEST_RUN);

function changeOf({ root }: DrawingProject) {
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(addingAll(PRICE, CODE_OF_NAMES)), settings);
  return { settings, targets };
}

async function roundOn(project: DrawingProject, shard?: Shard) {
  const { settings, targets } = changeOf(project);
  const asked = targetsAskedOfShard(targets, shard, false).targets;
  const { outcomes } = await tryAll(project.root, asked, { ...WAYS, settings, insideARun: false });
  const results = outcomes.map(({ mutant, result }) => ({ line: mutant.line, result }));
  return { results, drawn: project.takeDrawn() };
}

function drawnWith(by: string, drawn: readonly Drawn[]): string[] {
  return drawn.filter((one) => one.by === by).map((one) => one.drawn);
}

describe("a round over a property that notices each wrong change for about half of the inputs", () => {
  const project = makeProjectHoldingSomeNames(join(folder, "names"));
  let first: Awaited<ReturnType<typeof roundOn>>;
  let withAnotherSeedAround: typeof first;
  let shards: (typeof first)[];

  beforeAll(async () => {
    vi.stubEnv(SEED_VARIABLE, undefined);
    first = await roundOn(project);
    shards = [await roundOn(project, { index: 1, count: 2 }), await roundOn(project, { index: 2, count: 2 })];
    vi.stubEnv(SEED_VARIABLE, "5");
    withAnotherSeedAround = await roundOn(project);
  });

  it("gives the same list of results in two rounds, whatever seed the environment held", () => {
    expect(withAnotherSeedAround.results).toEqual(first.results);
    expect(first.results.map(({ line }) => line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(first.results.map(({ result }) => result))).toEqual(new Set(["noticed", "unnoticed"]));
  });

  it("gives in two shards together the list that one round gives", () => {
    expect(shards.map(({ results }) => results.length)).not.toContain(0);
    const together = shards.flatMap(({ results }) => results);
    expect(together.sort((one, other) => one.line - other.line)).toEqual(first.results);
  });

  it("draws the same inputs on the code as it is, on the file broken at its top and on every wrong change", () => {
    const drawn = drawnWith("no seed", first.drawn);
    expect(drawn).toHaveLength(1 + 1 + first.results.length);
    expect(new Set(drawn).size).toBe(1);
    for (const { drawn: again } of [withAnotherSeedAround, ...shards])
      expect(new Set(drawnWith("no seed", again))).toEqual(new Set(drawn));
  });

  it("draws those inputs also when the tests are only run to prepare a round", async () => {
    vi.stubEnv(SEED_VARIABLE, undefined);
    const { settings, targets } = changeOf(project);
    const { toRun } = findTestsOfChange(project.root, targets, settings, false);
    await prepareRound(project.root, targets, toRun, { ...WAYS, settings });
    expect(drawnWith("no seed", project.takeDrawn())).toEqual(drawnWith("no seed", first.drawn).slice(0, 1));
  });

  it("is the only one given the seed: runs started by hand get none and draw new inputs", async () => {
    vi.stubEnv(SEED_VARIABLE, undefined);
    await roundOn(project, { index: 1, count: 2 });
    const byHand = [runVitestByHand(project), runVitestByHand(project)];
    expect(byHand.map(({ status }) => status)).toEqual([0, 0]);
    expect(new Set(first.drawn.map(({ given }) => given))).toEqual(new Set([SEED_OF_THE_GATE]));
    expect(byHand.flatMap(({ drawn }) => drawn.map(({ given }) => given))).toEqual(Array(4).fill("nothing"));
    const drawn = [first, ...byHand].map((run) => drawnWith("no seed", run.drawn)[0]);
    expect(new Set(drawn).size).toBe(3);
  });

  it("leaves a property that names its own seed the inputs that it draws outside the gate", () => {
    vi.stubEnv(SEED_VARIABLE, undefined);
    const [outside] = drawnWith("own seed", runVitestByHand(project).drawn);
    expect(outside).toMatch(/^[01]{64}$/);
    expect(new Set(drawnWith("own seed", first.drawn))).toEqual(new Set([outside]));
  });

  it("draws what a run by hand draws that is given the same seed", () => {
    vi.stubEnv(SEED_VARIABLE, SEED_OF_THE_GATE);
    const { status, drawn } = runVitestByHand(project);
    expect(status).toBe(0);
    expect(drawnWith("no seed", drawn)).toEqual(drawnWith("no seed", first.drawn).slice(0, 1));
  });
});

describe("the result of the tool run as a program", () => {
  it("names, right after the counts, the seed that every test file found in its environment", () => {
    const project = makeProjectHoldingSomeNames(join(folder, "program"));
    const patch = join(folder, "program.patch");
    writeFileSync(patch, addingAll(PRICE, CODE_OF_NAMES));
    vi.stubEnv(SEED_VARIABLE, "5");
    const { status, printed } = runMutationTool(["--root", project.root, "--patch", patch, "--copies", "2"]);
    expect(status).toBe(1);
    const [counts, seedLine] = printed.slice(printed.lastIndexOf("\nMutation: ") + 1).split("\n");
    expect(counts).toMatch(/^Mutation: 10 wrong changes were made to the lines of this change, /);
    expect(seedLine).toBe(SEED_GIVEN);
    const named = /BOROS_MUTATION_SEED=(-?\d+)/.exec(seedLine ?? "")?.[1];
    expect(new Set(project.takeDrawn().map(({ given }) => given))).toEqual(new Set([named]));
  });
});

describe("the seed that the tests of this repository take from the environment", () => {
  it("is laid beside the other settings of fast-check, which stay", () => {
    const project = makeProjectWithOwnSettings(join(folder, "settings"));
    vi.stubEnv(SEED_VARIABLE, SEED_OF_THE_GATE);
    const [first, second] = [runVitestByHand(project), runVitestByHand(project)];
    expect(first.drawn).toHaveLength(3);
    expect(second.drawn).toEqual(first.drawn);
  });

  it.each(["-2147483648", "2147483647", "0"])("may be %s", (seed) => {
    const project = makeProjectHoldingSomeNames(join(folder, `seed-${seed}`));
    vi.stubEnv(SEED_VARIABLE, seed);
    expect(runVitestByHand(project)).toMatchObject({ status: 0, drawn: [{ given: seed }, { given: seed }] });
  });

  it.each(["-2147483649", "2147483648", "1.5", "1e3", "seven", ""])(
    "ends the run with a sentence that says so when it is '%s', which is no seed",
    (seed) => {
      const project = makeProjectHoldingSomeNames(join(folder, `no-seed-${seed}`));
      vi.stubEnv(SEED_VARIABLE, seed);
      const { status, printed, drawn } = runVitestByHand(project);
      expect(status).toBe(1);
      expect(printed).toContain(
        `BOROS_MUTATION_SEED holds "${seed}", which fast-check cannot take as a seed. Give a whole number from -2147483648 to 2147483647, or take the variable out to have new inputs drawn on every run.`,
      );
      expect(drawn).toEqual([]);
    },
  );
});
