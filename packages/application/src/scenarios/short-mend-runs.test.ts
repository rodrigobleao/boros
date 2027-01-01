import { PolicySchema, type UnnoticedChanges } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { handClock } from "../testing/clocks.ts";
import type { FakeEnding } from "../testing/endings.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { basesOfRuns, replantings, runsOfSteps } from "../testing/newer-trunk.ts";
import { changeGreeting, eventsOfStream, landOnce } from "../testing/refused-on-newer-trunk.ts";
import {
  DETAIL_OF_REFUSAL_OVER_LINES,
  NOTES_FROM_ELSEWHERE,
  SHORT_MENDS_OF_TWO_LINES,
  shopRefusedOverLines,
  TEST_OF_PRICE,
  TWO_REFUSED_LINES,
} from "../testing/refused-over-lines.ts";
import { statusOf, stream, tell } from "../testing/requests.ts";

const LINES_TOLD = [
  "The check mutation refused the change: it made 2 lines of it wrong, one wrong change at a time, and no test failed. The lines, and what was made wrong at each:",
  "- src/price.ts, line 3: `round();` left out; `<=` for `<`",
  "- src/page.ts, line 8: `case` left out",
  "Write the tests that notice this:",
].join("\n");
const WHAT_A_MEND_IS_NOT_TOLD = [
  "Sell books",
  "Add the model",
  "Add the endpoint",
  "Expose the books.",
  DETAIL_OF_REFUSAL_OVER_LINES,
  "These steps wrote them",
  "git diff",
  "at the project's remote",
  "trunk took other work",
];
const MOVED = "The trunk took other work since, and what the check refused may come from what it holds now.";
const DECIDED = { project: PROJECT_CHECKED_ONCE_WHOLE, policy: SHORT_MENDS_OF_TWO_LINES };
const MADE_BY_STEPS = { price: "the price\n", test: undefined, notes: undefined };
const WITH_MEND_BEGUN = { ...MADE_BY_STEPS, test: "expects the price\n" };

function textsToldToRun(app: TestApplication, run: number): string[] {
  const { opening = "", followUp = "" } = runsOfSteps(app).at(run)?.brief ?? {};
  return [opening, followUp];
}

async function deliver(
  shop = shopRefusedOverLines("moves"),
  more: Parameters<typeof testApplication>[0] = {},
) {
  const app = testApplication({ ...shop, ...DECIDED, ...more });
  await changeGreeting(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return { app, ...shop };
}

describe("a run that answers a refusal over few lines", () => {
  it("is told the lines and what went unnoticed there, in its session or a new one, and nothing of the work", async () => {
    const { app } = await deliver();

    const mend = runsOfSteps(app).at(-1);
    expect(mend?.session).toBeDefined();
    const [opening = "", followUp = ""] = textsToldToRun(app, -1);
    expect(opening.startsWith("You are mending one refusal of a change")).toBe(true);
    expect(opening).toContain(`\n\n${LINES_TOLD}`);
    expect(opening).toContain("\n- tests: `run-the-tests`\n");
    expect(opening).toContain("\n\nLeave your changes uncommitted.\n\nEnd with your report");
    expect(followUp.startsWith(LINES_TOLD)).toBe(true);
    for (const left of WHAT_A_MEND_IS_NOT_TOLD) expect(`${opening}${followUp}`).not.toContain(left);
  });

  it("is not told that nothing judges its work when only the remote does", async () => {
    const project = ProjectConfigSchema.parse({ ...PROJECT_CHECKED_ONCE_WHOLE, gates: [] });
    const { app } = await deliver(undefined, { project });
    expect(textsToldToRun(app, -1)[0]).toMatch(/that is there\.\n\nboros writes the commit message/);
  });

  it("finds its folder as the refused work left it when the trunk took other work since", async () => {
    const { app, filesAtStart } = await deliver();

    expect(replantings(app)).toEqual([]);
    expect(filesAtStart.at(-1)).toEqual(MADE_BY_STEPS);
    expect(app.world.opened).toContain("reopen stream-1");
    expect(new Set(await basesOfRuns(app)).size).toBe(1);
    expect(app.world.memory.trunkFile(NOTES_FROM_ELSEWHERE)).toBe("from elsewhere\n");
    expect(app.world.memory.trunkFile(TEST_OF_PRICE)).toBe("expects the price\n");
  });

  it("is told them as the rescue too, which starts a session of its own in the same folder", async () => {
    const rescue = { runtime: "fake", model: "the-strongest" };
    const { routes } = SHORT_MENDS_OF_TWO_LINES;
    const policy = PolicySchema.parse({
      ...SHORT_MENDS_OF_TWO_LINES,
      maxAttemptsPerStep: 1,
      routes: { ...routes, rescue },
    });
    const { app, filesAtStart } = await deliver(undefined, { policy });

    const mend = runsOfSteps(app).at(-1);
    expect(mend).toMatchObject({ route: rescue });
    expect(mend?.session).toBeUndefined();
    expect(mend?.brief.opening).toContain(LINES_TOLD);
    expect(mend?.brief.opening).not.toContain("Sell books");
    expect(filesAtStart.at(-1)).toEqual(MADE_BY_STEPS);
    expect(replantings(app)).toEqual([]);
  });

  it("is told them when the checks refused the work on top of a trunk that moved, which moved again since", async () => {
    const shop = shopRefusedOverLines("stays");
    const { world, checks } = shop;
    const { onChecks } = checks;
    world.onReview = () => {
      landOnce(world, NOTES_FROM_ELSEWHERE, "from elsewhere\n");
      return { verdict: "approve", findings: [] };
    };
    checks.onChecks = (commit) => {
      if (!world.memory.repository.filesOf(commit).has(NOTES_FROM_ELSEWHERE)) return { kind: "passed" };
      landOnce(world, "docs/later.md", "later\n");
      return onChecks(commit);
    };
    const { app, filesAtStart } = await deliver(shop);

    const refusal = (await eventsOfStream(app)).find(({ type }) => type === "GatesFailed");
    expect(refusal).toMatchObject({ purpose: "integration" });
    expect(textsToldToRun(app, -1)[1]?.startsWith(LINES_TOLD)).toBe(true);
    expect(filesAtStart.at(-1)).toEqual({ ...MADE_BY_STEPS, notes: "from elsewhere\n" });
    expect(replantings(app)).toEqual([]);
  });
});

describe("a run that comes after the first one of a short mend", () => {
  async function firstMendEnds(ending: FakeEnding, usage = {}) {
    const shop = shopRefusedOverLines("moves");
    const { world, filesAtStart } = shop;
    const { usage: usual, onRun } = world;
    world.onRun = async (request) => {
      const ended = await onRun(request);
      const isFirstMend = filesAtStart.length === 3;
      world.usage = isFirstMend ? { ...usual, ...usage } : usual;
      return isFirstMend ? ending : ended;
    };
    const clock = handClock();
    const app = testApplication({ ...shop, ...DECIDED, clock });
    await changeGreeting(app);
    if ((await statusOf(app, stream)).status === "parked") await tell(app, stream, { type: "ResumeStream" });
    clock.advance(1_000 * 60_000);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(replantings(app)).toEqual([]);
    expect(filesAtStart.slice(2)).toEqual([MADE_BY_STEPS, WITH_MEND_BEGUN]);
    return textsToldToRun(app, 3);
  }

  it.each<[string, FakeEnding, string, string]>([
    [
      "was cut short",
      { kind: "postponed", why: "Out of quota." },
      "An earlier run of this step was cut short.",
      "You were cut short. Go on with the step",
    ],
    [
      "something outside stopped",
      { kind: "answered", answer: { status: "outside", summary: "The disk is full." } },
      "An earlier run of this step said that what stopped it is outside this folder: The disk is full.",
      "You said that what stopped you is outside this folder: The disk is full.",
    ],
  ])(
    "goes on in the same folder when that one %s, and hears the lines only in a new session",
    async (_how, ending, toldAnew, toldAgain) => {
      const [opening = "", followUp = ""] = await firstMendEnds(ending);

      expect(opening).toContain(LINES_TOLD);
      expect(opening).toContain(`\n\n${toldAnew}`);
      expect(opening).not.toContain("Sell books");
      expect(followUp.startsWith(toldAgain)).toBe(true);
      expect(followUp).not.toContain("src/price.ts");
    },
  );

  it("hears the lines again when that one ended before its agent had a turn", async () => {
    const [opening] = await firstMendEnds({ kind: "failed", why: "No key." }, { turns: 0 });
    expect(opening).toContain(LINES_TOLD);
  });

  it("is told that one's failure as any run, in the same folder", async () => {
    const [opening, followUp] = await firstMendEnds({ kind: "failed", why: "It is hard." });
    expect(opening).toContain("The goal of the whole work:\nSell books");
    expect(opening).not.toContain(LINES_TOLD);
    expect(followUp?.startsWith("Your last run stopped and said: It is hard.\n")).toBe(true);
  });

  it("is told of a gate of this machine that refused the mend as any run, in the same folder", async () => {
    const shop = shopRefusedOverLines("moves");
    const { world, filesAtStart } = shop;
    world.onGates = () =>
      filesAtStart.length === 3
        ? { kind: "failed", gate: "tests", detail: "expected 2, got 3", certain: true }
        : { kind: "passed" };
    const { app } = await deliver(shop);

    const [opening, followUp] = textsToldToRun(app, 3);
    expect(opening).toContain("The goal of the whole work:\nSell books");
    expect(opening).toContain("Step 2 of 2: Add the endpoint\nExpose the books.");
    expect(opening).toContain("the check tests refused it. The end of what the check printed:\nexpected 2");
    expect(followUp?.startsWith("The check tests refused your work.")).toBe(true);
    for (const text of [opening, followUp]) expect(text).not.toContain(LINES_TOLD);
    expect(filesAtStart.slice(2)).toEqual([MADE_BY_STEPS, WITH_MEND_BEGUN]);
    expect(replantings(app)).toEqual([]);
  });
});

describe("a refusal that opened no short mend", () => {
  const withoutShortWay = PolicySchema.parse({
    ...SHORT_MENDS_OF_TWO_LINES,
    gates: { rerunsOnFailure: 0, shortMendLines: 0 },
  });
  const onlyOneLine = PolicySchema.parse({
    ...SHORT_MENDS_OF_TWO_LINES,
    gates: { rerunsOnFailure: 0, shortMendLines: 1 },
  });

  it.each<[string, { unnoticed: UnnoticedChanges; policy?: typeof withoutShortWay }]>([
    ["its lines cannot be read", { unnoticed: { kind: "unreadable" } }],
    ["another check refused too", { unnoticed: { kind: "not_alone" } }],
    ["the policy turns the short way off", { unnoticed: TWO_REFUSED_LINES, policy: withoutShortWay }],
    ["it is over more lines than the policy allows", { unnoticed: TWO_REFUSED_LINES, policy: onlyOneLine }],
  ])(
    "is told and opened as one whose log says nothing of its lines, when %s",
    async (_why, { unnoticed, policy = SHORT_MENDS_OF_TWO_LINES }) => {
      const old = shopRefusedOverLines("moves", "not told");
      const asBefore = await deliver(old, { policy });
      const { app, filesAtStart } = await deliver(shopRefusedOverLines("moves", unnoticed), { policy });

      const told = textsToldToRun(app, -1);
      expect(told).toEqual(textsToldToRun(asBefore.app, -1));
      for (const text of told) {
        expect(text).toContain(`\n${DETAIL_OF_REFUSAL_OVER_LINES}\n`);
        expect(text).toContain(MOVED);
      }
      expect(filesAtStart.at(-1)).toEqual({ ...MADE_BY_STEPS, notes: "from elsewhere\n" });
      expect(filesAtStart).toEqual(asBefore.filesAtStart);
      expect(replantings(app)).toEqual(["replant stream-1"]);
    },
  );
});
