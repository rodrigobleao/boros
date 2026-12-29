import { describe, expect, it } from "vitest";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { basesOfRuns, replantings, runsOfSteps } from "../testing/newer-trunk.ts";
import {
  changeGreeting,
  eventsOfStream,
  GREETING,
  GREETING_OF_REPAIR,
  PAGE,
  PARTS_OF_SHOP,
  REFUSED_BY_TEST,
  REFUSED_BY_TEXT,
  shopWhoseTrunk,
  TEST_OF_GREETING,
  type TrunkDuringWork,
} from "../testing/refused-on-newer-trunk.ts";
import { statusOf, stream } from "../testing/requests.ts";

const REPORT = "End with your report: whether the step is done";
const MOVED = "The trunk took other work since, and what the check refused may come from what it holds now.";
const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";
const MARKS =
  "These lines hold such a mark, and those files may hold more of them than are listed:\nsrc/greeting.ts, line 1: <<<<<<< the trunk\nsrc/greeting.ts, line 5: >>>>>>> the stream";
const COMMITTED =
  "each one done and committed:\n1. Add the model\n2. Add the endpoint\nSee the work of all of them with: git diff main...HEAD\n";
const LOOSE =
  "each one done:\n1. Add the model\n2. Add the endpoint\nNo commit holds the work of these steps now. See it with: git diff HEAD\n";
const WRITTEN_BY_FIRST_STEP =
  "These steps wrote them, or changed the files they are in:\n1. Add the model\nYou may mend";

async function deliver(how: TrunkDuringWork) {
  const shop = shopWhoseTrunk(how);
  const app = testApplication({ ...PARTS_OF_SHOP, ...shop });
  await changeGreeting(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "merged", commit: app.world.trunk });
  const { opening = "", followUp = "" } = runsOfSteps(app).at(-1)?.brief ?? {};
  return { app, ...shop, told: [opening.slice(opening.indexOf("Every step of this request")), followUp] };
}

async function refusalsIn(app: TestApplication) {
  return (await eventsOfStream(app)).filter(({ type }) => type === "GatesFailed");
}

const timesToldIn = (text: string, words: string) => text.split(words).length - 1;

describe("a whole change that a check at the remote refuses for what the trunk gained", () => {
  it("is mended by a run that sees the test that entered in its folder, and enters the trunk with that one refusal", async () => {
    const { app, foldersAtStart, checks } = await deliver("gains a test");

    expect(foldersAtStart).toEqual([
      { greeting: "hello\n", test: undefined },
      { greeting: "good morning\n", test: undefined },
      { greeting: "good morning\n", test: "expects hello\n" },
    ]);
    expect(await refusalsIn(app)).toStrictEqual([
      {
        type: "GatesFailed",
        purpose: "change",
        gate: "mutation",
        detail: REFUSED_BY_TEST,
        writtenBySteps: [0],
        trunkUnder: app.world.memory.repository.lineOf(app.world.trunk).at(-2),
      },
    ]);
    expect(checks.judged).toHaveLength(2);
    expect(replantings(app)).toEqual(["replant stream-1"]);
    const [first, second, repair] = await basesOfRuns(app);
    expect(second).toBe(first);
    expect(repair).toBe(app.world.memory.repository.lineOf(app.world.trunk).at(-2));
    expect(app.world.memory.trunkFile(TEST_OF_GREETING)).toBe(`expects ${GREETING_OF_REPAIR}`);
    expect(app.world.memory.trunkFile(GREETING)).toBe(GREETING_OF_REPAIR);
    expect(app.world.memory.trunkFile(PAGE)).toBe("the page\n");
  });

  it("is told what the check printed, how to see work that no commit holds, and once that the trunk moved", async () => {
    const { told } = await deliver("gains a test");

    for (const text of told) {
      expect(text).toContain(`\n${REFUSED_BY_TEST}\n`);
      expect(text).toContain(LOOSE);
      expect(text).toContain(WRITTEN_BY_FIRST_STEP);
      expect(text).toContain(`are of.\n${MOVED}\n${PUT_ON_THE_TRUNK}\n\n${REPORT}`);
      expect(timesToldIn(text, "The trunk took other work")).toBe(1);
      expect(text).not.toContain("<<<<<<<");
      expect(text).not.toContain("main...HEAD");
    }
  });

  it("holds both versions when the two changed the same line, is told which lines hold the marks, and enters once settled", async () => {
    const { app, told, foldersAtStart, checks } = await deliver("changes the same line");

    expect(foldersAtStart.at(-1)).toEqual({
      greeting: "<<<<<<< the trunk\nhowdy\n=======\ngood morning\n>>>>>>> the stream\n",
      test: undefined,
    });
    for (const text of told) {
      expect(text).toContain(`\n${REFUSED_BY_TEXT}\n`);
      expect(text).toContain(`are of.\n${MOVED}\n${PUT_ON_THE_TRUNK} Where both changed the same lines,`);
      expect(text).toContain(`Then make the checks pass.\n${MARKS}\n\n${REPORT}`);
      expect(timesToldIn(text, "The trunk took other work")).toBe(1);
    }
    expect(await refusalsIn(app)).toHaveLength(1);
    expect(checks.judged).toHaveLength(2);
    expect(replantings(app)).toEqual(["replant stream-1"]);
    expect(app.world.memory.trunkFile(GREETING)).toBe(GREETING_OF_REPAIR);
  });

  it("stays where it is when the trunk did not move, and is told what it was always told", async () => {
    const { app, told } = await deliver("stays");

    expect(replantings(app)).toEqual([]);
    expect(app.world.opened.filter((order) => order.startsWith("reopen"))).toEqual(["reopen stream-1"]);
    expect(new Set(await basesOfRuns(app)).size).toBe(1);
    for (const text of told) {
      expect(text).toContain(COMMITTED);
      expect(text).toContain(`whichever step the refused lines are of.\n\n${REPORT}`);
      expect(text).not.toContain("The trunk took other work");
      expect(text).not.toContain("git diff HEAD");
    }
  });

  it.each<TrunkDuringWork>(["gains a test", "changes the same line"])(
    "spends what the same refusal spends on a trunk that did not move, and adds no event, when the trunk %s",
    async (how) => {
      const spentIn = async (app: TestApplication) =>
        (await eventsOfStream(app)).map((body) =>
          "attempt" in body ? `${body.type} ${body.attempt}` : body.type,
        );
      const moved = await spentIn((await deliver(how)).app);
      expect(moved).toEqual(await spentIn((await deliver("stays")).app));
      expect(moved.filter((event) => event.startsWith("StepRetryGranted"))).toEqual(["StepRetryGranted 2"]);
    },
  );
});
