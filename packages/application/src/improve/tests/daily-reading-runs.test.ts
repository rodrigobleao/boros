import { MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import {
  finding,
  HOUR_MS,
  looksRecordedIn,
  parkedStream,
  projectToRead,
  SINCE_READ,
  UNTIL_READ,
} from "../../testing/daily-readings.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { improving } from "../../testing/proposing.ts";
import { until } from "../../testing/requests.ts";
import { takeDailyReading } from "../daily-reading.ts";

const FIRST_RUN = `propose-${UNTIL_READ}-1`;
const SECOND_RUN = `propose-${UNTIL_READ}-2`;
const ANSWER = { findings: [finding()], unexplained: [] };
const BROKE = { kind: "failed", why: "It broke." };
const NOT_READ = { problems: ["The days were not read. It broke."] };

describe("a reading whose run ended without an answer", () => {
  it("is asked once more and never a third time, and the days stay due for the next one", async () => {
    const { app, read, tell, clock, asked, looks } = await projectToRead([]);
    await read();
    await tell(parkedStream("books", UNTIL_READ + 2 * HOUR_MS));
    clock.advance(MS_PER_DAY);
    app.world.onPropose = () => BROKE;
    for (let look = 0; look < 4; look += 1) expect(await read()).toEqual(NOT_READ);
    const runs = [1, 2].map((attempt) => `propose-${UNTIL_READ + MS_PER_DAY}-${attempt}`);
    expect(asked().map(({ run, attempt }) => [run.id, attempt])).toEqual([
      [runs[0], 1],
      [runs[1], 2],
    ]);
    expect((await looks()).slice(1).map(({ run, ending, reading }) => [run, ending, reading])).toEqual([
      [runs[0], "failed", undefined],
      [runs[1], "failed", undefined],
    ]);

    app.world.onPropose = () => ANSWER;
    clock.advance(MS_PER_DAY);
    expect(await read()).toEqual({ problems: [] });
    expect((await looks()).at(-1)?.reading).toMatchObject({
      kind: "read",
      since: UNTIL_READ,
      until: UNTIL_READ + 2 * MS_PER_DAY,
      findings: [{ streams: ["books"] }],
    });
  });

  it("is recorded by the second run when that one answers", async () => {
    const { app, read, looks } = await projectToRead([parkedStream("books")]);
    app.world.onPropose = ({ attempt }) => (attempt === 1 ? BROKE : ANSWER);
    expect(await read()).toEqual(NOT_READ);
    expect(await read()).toEqual({ problems: [] });
    expect((await looks()).map(({ run, reading }) => [run, reading?.kind])).toEqual([
      [FIRST_RUN, undefined],
      [SECOND_RUN, "read"],
    ]);
  });

  it("says so in the first words that its runtime said", async () => {
    const { app, read } = await projectToRead([parkedStream("books")]);
    app.world.onPropose = () => ({ kind: "failed", why: "x".repeat(600) });
    expect(await read()).toEqual({ problems: [`The days were not read. ${"x".repeat(494)} [cut]`] });
  });

  it.each([
    ["another answer", { ideas: [] }, "findings"],
    ["a certainty that there is not", { ...ANSWER, findings: [finding({ certainty: "sure" })] }, "certainty"],
    ["an owner that there is not", { ...ANSWER, findings: [finding({ belongsTo: "us" })] }, "belongsTo"],
    ["nothing of what happened", { ...ANSWER, findings: [finding({ happened: " " })] }, "happened"],
    ["no cause", { ...ANSWER, findings: [finding({ cause: "" })] }, "cause"],
    ["nothing of why it may be wrong", { ...ANSWER, findings: [finding({ mayBeWrong: "" })] }, "mayBeWrong"],
    [
      "a commit with no id",
      { ...ANSWER, findings: [finding({ mended: { kind: "commit", commit: "" } })] },
      "commit",
    ],
    [
      "a size that there is not",
      { ...ANSWER, findings: [finding({ proposal: { change: "Mend it.", size: "huge", number: "0" } })] },
      "size",
    ],
  ])("is recorded with no reading when it gave %s", async (_what, answer, field) => {
    const { app, read, looks } = await projectToRead([parkedStream("books")]);
    app.world.onPropose = () => answer;
    const { problems } = await read();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^The reader ended without the findings that were asked\. What was wrong: /);
    expect(problems[0]).toContain(`${field} (`);
    const [look, ...others] = await looks();
    expect(others).toEqual([]);
    expect(look).toMatchObject({ run: FIRST_RUN, ending: "answered", opened: [] });
    expect(look).not.toHaveProperty("reading");
  });

  it("goes at once to the route that the policy names for a proposer that is held", async () => {
    const whileHeld = { runtime: "fake", model: "the-stand-in" };
    const propose = { runtime: "fake", model: "the-reader", whileHeld };
    const policy = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, propose } });
    const { app, read, asked, looks } = await projectToRead([parkedStream("books")], [], { policy });
    app.world.onPropose = ({ attempt }) =>
      attempt === 1
        ? { kind: "postponed", why: "Out of quota.", until: UNTIL_READ + HOUR_MS, model: "the-reader" }
        : ANSWER;
    expect(await read()).toEqual({ problems: [] });
    expect(asked().map(({ route }) => route.model)).toEqual(["the-reader", "the-stand-in"]);
    expect((await looks()).map(({ ending, reading }) => [ending, reading?.kind])).toEqual([
      ["postponed", undefined],
      ["answered", "read"],
    ]);
  });
});

describe("a daily reading whose request the vendor called invalid", () => {
  it("is a failed run: it is run once more, and its look says that it failed", async () => {
    const { app, read, asked, looks } = await projectToRead([parkedStream("books")]);
    app.world.onPropose = ({ attempt }) =>
      attempt === 1 ? { kind: "invalid_request", why: "A message has no text." } : ANSWER;
    await read();
    await read();
    expect(asked()).toHaveLength(2);
    expect((await looks()).map(({ ending, reading }) => [ending, reading?.kind])).toEqual([
      ["failed", undefined],
      ["answered", "read"],
    ]);
  });
});

describe("the process dying while the days of a project are read", () => {
  async function dieWhileReading(death: Death, answerOf: (attempt: number) => unknown) {
    const { app, clock, asked, looks } = await projectToRead([parkedStream("books")]);
    app.world.onPropose = ({ attempt }) => answerOf(attempt);
    const project = improving();
    const readTwice = async (living: Parameters<typeof takeDailyReading>[0]) => {
      await takeDailyReading(living, project);
      await takeDailyReading(living, project);
    };
    const dying = mortal(app, death);
    await Promise.race([readTwice(dying.app), dying.died]);
    await dying.atRest();

    clock.advance(HOUR_MS);
    const { store, world } = app;
    const survivor = testApplication({ store, world, project, clock, ids: sequentialIds("second") });
    const strays = await stopStrays(survivor);
    await readTwice(survivor);
    return { strays, asked: asked(), looks: await looks() };
  }

  it("dies at the one call that it makes outside for a run that answers, and at two when the first gives none", async () => {
    const calls = async (answerOf: (attempt: number) => unknown) => {
      const { app } = await projectToRead([parkedStream("books")]);
      app.world.onPropose = ({ attempt }) => answerOf(attempt);
      return callsIn(app, async (living) => {
        await takeDailyReading(living, improving());
        await takeDailyReading(living, improving());
      });
    };
    expect(await calls(() => ANSWER)).toBe(1);
    expect(await calls((attempt) => (attempt === 1 ? BROKE : ANSWER))).toBe(2);
  });

  it.each(everyDeath(1))(
    "at call $atCall, $moment it took effect: the next boros takes the reading, once, from one run",
    async (death) => {
      const { strays, asked, looks } = await dieWhileReading(death, () => ANSWER);
      expect(strays).toBe(0);
      expect(asked.map(({ run }) => run.id)).toEqual([FIRST_RUN]);
      expect(looks).toMatchObject([
        {
          run: FIRST_RUN,
          reading: { kind: "read", since: SINCE_READ, until: UNTIL_READ, findings: [{ streams: ["books"] }] },
        },
      ]);
      expect(looks).toHaveLength(1);
    },
  );

  it.each(everyDeath(2))(
    "at call $atCall, $moment it took effect, of a round of two runs: each run is asked and recorded once",
    async (death) => {
      const { asked, looks } = await dieWhileReading(death, (attempt) => (attempt === 1 ? BROKE : ANSWER));
      expect(asked.map(({ run }) => run.id)).toEqual([FIRST_RUN, SECOND_RUN]);
      expect(looks.map(({ run, reading }) => [run, reading?.kind])).toEqual([
        [FIRST_RUN, undefined],
        [SECOND_RUN, "read"],
      ]);
    },
  );

  it("leaves the run going, and the next boros judges its answer by the text that it was given", async () => {
    const late = "The remote of the project is away.";
    const { app, clock, tell, asked } = await projectToRead([parkedStream("books")]);
    const answer = Promise.withResolvers<unknown>();
    app.world.onPropose = () => answer.promise;
    const dying = mortal(app, { atCall: 1, moment: "after" });
    void takeDailyReading(dying.app, improving());
    await until(() => asked().length === 1);

    await tell([...parkedStream("maps", UNTIL_READ + HOUR_MS, late)]);
    clock.advance(2 * HOUR_MS);
    const { store, world } = app;
    const survivor = testApplication({ store, world, project: improving(), clock });
    expect(await stopStrays(survivor)).toBe(0);
    answer.resolve({ findings: [finding(), finding({ happened: "Late.", quote: late })], unexplained: [] });
    await dying.atRest();
    expect(await takeDailyReading(survivor, improving())).toEqual({
      problems: [
        'The finding "Late." was dropped: its quote is not in the history of a stream that its signals name.',
      ],
    });
    expect(asked()).toHaveLength(1);
    expect(await looksRecordedIn(survivor)).toMatchObject([
      { run: FIRST_RUN, reading: { until: UNTIL_READ, findings: [{ happened: "A stream was parked." }] } },
    ]);
  });
});
