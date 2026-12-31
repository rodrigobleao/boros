import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_PLANNING,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, open, statusOf, stream } from "../../testing/requests.ts";
import { GUIDE_FILES } from "../comment-rule.ts";

const LIMIT_CHARS = 1_000;
const policyWithDefaultLimit = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});
const policy = PolicySchema.parse({ ...policyWithDefaultLimit, maxDesignNoteChars: LIMIT_CHARS });

const NOTE = "docs/design/search.md";
const WORDS = "# Search\n\nReaders search the catalogue by author.\n";
const INTENT = "Let readers search the catalogue, as docs/design/search.md says.";

const HELD = "A design note that the request names, as the trunk holds it: docs/design/search.md";
const MISSING = "The request names a design note that the trunk does not hold: docs/design/search.md";
const CUT =
  "[This design note is longer than what a brief joins, so it was cut here. The rest of it is in the file docs/design/search.md.]";

const PURPOSES = ["plan", "implement", "review"];

function worldWhoseTrunkHolds(files: Readonly<Record<string, string>>): FakeWorld {
  const world = new FakeWorld();
  world.onChange = () => ({ paths: ["package.json"], lines: 12 });
  for (const [path, words] of Object.entries(files)) world.memory.repository.land(path, words);
  return world;
}

function recordTrunkReadsButTheGuide(world: FakeWorld): string[] {
  const reads: string[] = [];
  const { trunkFile } = world;
  world.trunkFile = async (project, path, ...commit) => {
    if (GUIDE_FILES.includes(path)) return trunkFile(project, path, ...commit);
    reads.push(["ask", path, ...commit].join(" "));
    const words = await trunkFile(project, path, ...commit);
    reads.push(`answer ${path}`);
    return words;
  };
  return reads;
}

async function deliver(intent: string, world: FakeWorld, policyOfRuns = policy) {
  const app = testApplication({ world, policy: policyOfRuns });
  await open(app, stream, intent);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  expect(world.requests.map(({ purpose }) => purpose)).toEqual(PURPOSES);
  return {
    openings: world.requests.map(({ brief }) => brief.opening),
    history: await historyOf(app, stream),
  };
}

describe("a stream whose intent names a design note", () => {
  it("shows the note whole under its path to its planner, to whoever carries out its step and to its reviewer", async () => {
    const { openings } = await deliver(INTENT, worldWhoseTrunkHolds({ [NOTE]: WORDS }));

    const told = `\n\n${HELD}\n${WORDS}\n\n`;
    expect(openings).toEqual([
      expect.stringContaining(`Use as few steps as the work has.${told}A stream holds 20 steps at most`),
      expect.stringContaining(`Leave your changes uncommitted.${told}End with your report: `),
      expect.stringContaining(`Leave style to the linter.${told}Answer approve when you found no problem`),
    ]);
  });

  it("shows the words that the trunk holds when each run is asked for, whatever its workspace holds", async () => {
    const world = worldWhoseTrunkHolds({ [NOTE]: "As the planner reads it." });
    const inTheWorkspace: (string | undefined)[] = [];
    const moveTrunkTo = (words: string) => {
      inTheWorkspace.push(world.memory.read(`memory://${stream}`, NOTE));
      world.memory.repository.land(NOTE, words);
    };
    world.onPlan = () => {
      moveTrunkTo("As the step reads it.");
      return { steps: [{ title: "Do the work", instructions: "Do what was asked." }], assumptions: [] };
    };
    world.onRun = () => {
      moveTrunkTo("As the review reads it.");
      return { kind: "succeeded", summary: "done" };
    };
    const { openings } = await deliver(INTENT, world);

    expect(openings).toEqual([
      expect.stringContaining(`\n\n${HELD}\nAs the planner reads it.\n\n`),
      expect.stringContaining(`\n\n${HELD}\nAs the step reads it.\n\n`),
      expect.stringContaining(`\n\n${HELD}\nAs the review reads it.\n\n`),
    ]);
    expect(inTheWorkspace).toEqual(["As the planner reads it.", "As the planner reads it."]);
  });

  it("has a note read whole at the limit of the policy, and cut one character over it with the rest said to be in the file", async () => {
    const longest = "x".repeat(LIMIT_CHARS);
    const whole = await deliver(INTENT, worldWhoseTrunkHolds({ [NOTE]: longest }));
    const cut = await deliver(INTENT, worldWhoseTrunkHolds({ [NOTE]: `${longest}y` }));

    for (const opening of whole.openings) expect(opening).toContain(`\n\n${HELD}\n${longest}\n\n`);
    for (const opening of cut.openings) expect(opening).toContain(`\n\n${HELD}\n${longest}\n${CUT}\n\n`);
  });

  it("is told that a note is missing when the trunk does not hold it, and is planned and run all the same", async () => {
    const { openings } = await deliver(INTENT, worldWhoseTrunkHolds({ "docs/design/other.md": WORDS }));

    for (const opening of openings) {
      expect(opening).toContain(`\n\n${MISSING}\n\n`);
      expect(opening).not.toContain(WORDS);
    }
  });

  it("has its notes read one by one from the copy of the trunk, in the order of the intent", async () => {
    const world = worldWhoseTrunkHolds({ [NOTE]: WORDS, "docs/design/api.md": "# The API" });
    const reads = recordTrunkReadsButTheGuide(world);
    const { openings } = await deliver(
      "Follow docs/design/store.md, docs/design/search.md and docs/design/api.md, docs/design/store.md first.",
      world,
    );

    const told = [
      "The request names a design note that the trunk does not hold: docs/design/store.md",
      `${HELD}\n${WORDS}`,
      "A design note that the request names, as the trunk holds it: docs/design/api.md\n# The API",
    ].join("\n\n");
    for (const opening of openings) expect(opening).toContain(`\n\n${told}\n\n`);
    const readsOfOneRun = ["docs/design/store.md", NOTE, "docs/design/api.md"].flatMap((path) => [
      `ask ${path}`,
      `answer ${path}`,
    ]);
    expect(reads).toEqual(PURPOSES.flatMap(() => readsOfOneRun));
  });

  it("is planned, implemented and reviewed when it names four notes that no brief could hold together", async () => {
    const notes = ["one", "two", "three", "four"].map((name) => ({
      path: `docs/design/${name}.md`,
      words: `# ${name}\n`.padEnd(40_000, name),
    }));
    const paths = notes.map(({ path }) => path);
    const world = worldWhoseTrunkHolds(Object.fromEntries(notes.map(({ path, words }) => [path, words])));
    await deliver(`Follow ${paths.join(", ")}.`, world, policyWithDefaultLimit);

    const told = [
      ...notes
        .slice(0, 2)
        .map(
          ({ path, words }) =>
            `A design note that the request names, as the trunk holds it: ${path}\n${words.slice(0, 30_000)}\n[This design note is longer than what a brief joins, so it was cut here. The rest of it is in the file ${path}.]`,
        ),
      "The request names a design note that the trunk holds and this brief has no room for. Read it in the file: docs/design/three.md",
      "The request names a design note that the trunk holds and this brief has no room for. Read it in the file: docs/design/four.md",
    ].join("\n\n");
    for (const request of world.requests) {
      expect(request.brief.opening).toContain(`\n\n${told}\n\n`);
      expect(RunRequestSchema.safeParse(request).data).toEqual(request);
    }
  });

  it("leaves the same log whether the trunk holds the note or not", async () => {
    const given = await deliver(INTENT, worldWhoseTrunkHolds({ [NOTE]: WORDS }));
    const without = await deliver(INTENT, worldWhoseTrunkHolds({ "docs/design/other.md": WORDS }));

    expect(given.openings).not.toEqual(without.openings);
    expect(given.history).toEqual(without.history);
  });
});

describe("a stream whose intent names no design note", () => {
  it.each([
    ["a path outside the folder of the notes", "Follow docs/other/a.md here."],
    ["the address of a note", "Follow https://host.example/shop/blob/main/docs/design/search.md here."],
    ["no path", "Let readers search the catalogue by author."],
  ])("has nothing read and nothing joined for %s", async (_what, intent) => {
    const files = { "docs/other/a.md": "Another text.", [NOTE]: WORDS };
    const world = worldWhoseTrunkHolds(files);
    const reads = recordTrunkReadsButTheGuide(world);
    const { openings } = await deliver(intent, world);

    expect(reads).toEqual([]);
    expect(openings).toEqual([
      expect.stringContaining("Use as few steps as the work has.\n\nA stream holds 20 steps at most"),
      expect.stringContaining("Leave your changes uncommitted.\n\nEnd with your report: "),
      expect.stringContaining("Leave style to the linter.\n\nAnswer approve when you found no problem"),
    ]);
    for (const opening of openings) {
      expect(opening).not.toContain("design note");
      for (const words of Object.values(files)) expect(opening).not.toContain(words);
    }
  });
});

const NOTE_READ = 1;
const CALLS_OF_A_REVIEW = CALLS_OF_LOOKING_FOR_A_GUIDE + 2;
const CALL_THAT_ASKS_THE_PLANNER = 5;
const CALL_THAT_STARTS_THE_STEP = 10;
const CALL_THAT_ASKS_THE_REVIEWER = 18;
const CALLS_WITH_A_NOTE =
  NOTE_READ +
  CALLS_OF_A_PLANNING +
  NOTE_READ +
  CALLS_OF_A_STEP +
  NOTE_READ +
  CALLS_OF_A_REVIEW +
  CALLS_FROM_THE_TRUNK_ON;

async function dieAndGoOn(death: Death, world: FakeWorld) {
  const store = new MemoryStore();
  const dying = mortal(testApplication({ store, world, policy, ids: sequentialIds("first") }), death);
  await open(dying.app, stream, INTENT);
  await Promise.race([runUntilIdle(dying.app), dying.died]);
  await dying.atRest();
  const survivor = testApplication({ store, world, policy, ids: sequentialIds("second") });
  await runUntilIdle(survivor);
  return survivor;
}

describe("the process dying at any call, with a stream whose intent names a design note", () => {
  it("dies at every call that the work makes, the reads of the note too: none is left out", async () => {
    const world = worldWhoseTrunkHolds({ [NOTE]: WORDS });
    const calls = await callsIn(testApplication({ world, policy }), async (app) => {
      await open(app, stream, INTENT);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_NOTE);
  });

  it.each(everyDeath(CALLS_WITH_A_NOTE))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, and each run asked for again has the same brief",
    async (death) => {
      const lived = await deliver(INTENT, worldWhoseTrunkHolds({ [NOTE]: WORDS }));
      const world = worldWhoseTrunkHolds({ [NOTE]: WORDS });
      world.remembers = false;
      const survivor = await dieAndGoOn(death, world);

      const neverReadWithoutChecks = { kind: "asked", reading: 1 };
      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: neverReadWithoutChecks,
      });
      const openings = world.requests.map(({ brief }) => brief.opening);
      expect([...new Set(openings)]).toEqual(lived.openings);
    },
  );

  it.each([
    ["plan", CALL_THAT_ASKS_THE_PLANNER, ["plan", "plan", "implement", "review"]],
    ["implement", CALL_THAT_STARTS_THE_STEP, ["plan", "implement", "implement", "review"]],
    ["review", CALL_THAT_ASKS_THE_REVIEWER, ["plan", "implement", "review", "review"]],
  ])(
    "right after the agent of the purpose %s worked, and its report was lost: it is asked again with the same brief",
    async (purpose, atCall, asked) => {
      const world = worldWhoseTrunkHolds({ [NOTE]: WORDS });
      world.remembers = false;
      await dieAndGoOn({ atCall, moment: "after" }, world);

      expect(world.requests.map((request) => request.purpose)).toEqual(asked);
      const [first, again] = world.requests.filter((request) => request.purpose === purpose);
      expect(first?.brief.opening).toContain(`\n\n${HELD}\n${WORDS}\n\n`);
      expect(again?.brief).toEqual(first?.brief);
    },
  );
});
