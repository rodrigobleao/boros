import { describe, expect, it } from "vitest";
import { WaitGivenUp } from "../../agent/closing.ts";
import type { AgentRuntime } from "../../ports.ts";
import { waitForEver } from "../../testing/closing-boros.ts";
import { parkedStream, projectToRead } from "../../testing/daily-readings.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { ON_BLOG, ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseAndEndWorkOn, pauseOn } from "../../testing/pauses-given.ts";
import { isSecondQuestion, issuesUnderReading, worthDoing } from "../../testing/readings-of-issues.ts";
import { until } from "../../testing/requests.ts";
import {
  BOTH_RUNS,
  firstIssueTooLong,
  REFERENCE,
  requests,
  SHORTER,
} from "../../testing/requests-too-long.ts";

async function issuesDue() {
  const reading = issuesUnderReading({ issues: 1 });
  reading.answerWith({ 1: worthDoing() });
  return reading;
}

const READINGS = [
  { reading: "the reading of the days", make: () => projectToRead([parkedStream("books")]) },
  { reading: "the reading of the issues", make: issuesDue },
];

function doOnceAfter(
  { world }: TestApplication,
  call: keyof AgentRuntime,
  act: () => Promise<void>,
  callsToLetPass = 0,
) {
  const real = world[call].bind(world);
  let calls = 0;
  Object.assign(world, {
    [call]: async (asked: never) => {
      const isTheOne = calls === callsToLetPass;
      calls += 1;
      const answer = await real(asked);
      if (isTheOne) await act();
      return answer;
    },
  });
}

describe.each(READINGS)("$reading, under a pause", ({ make }) => {
  it.each([{ scope: ON_SHOP }, { scope: ON_INSTALLATION }])(
    "is ended when it is given, keeps no answer and no failure, and is taken again under the same name: %o",
    async ({ scope }) => {
      const { app, read, asked, looks } = await make();
      const { onPropose } = app.world;
      app.world.onPropose = waitForEver;
      const reading = expect(read()).rejects.toBeInstanceOf(WaitGivenUp);
      await until(() => asked().length === 1);
      const before = await looks();
      expect((await pauseAndEndWorkOn(app, scope)).ended).toBe(1);
      await reading;
      expect(await read()).toEqual({ problems: [] });
      expect([await looks(), asked().length]).toEqual([before, 1]);

      app.world.onPropose = onPropose;
      await liftPauseOn(app, scope);
      await read();
      expect(asked()).toHaveLength(2);
      expect(asked()[1]?.run).toEqual(asked()[0]?.run);
      expect(await looks()).toHaveLength(before.length + 1);
    },
  );

  it("starts no run when the pause comes right before it, and starts it once the pause is over", async () => {
    const { app, read, asked, looks } = await make();
    let before = await looks();
    doOnceAfter(app, "resume", async () => {
      before = await looks();
      await pauseOn(app, ON_SHOP);
    });
    await expect(read()).rejects.toBeInstanceOf(WaitGivenUp);
    expect(asked()).toEqual([]);
    expect(await looks()).toEqual(before);
    await liftPauseOn(app, ON_SHOP);
    await read();
    expect(asked()).toHaveLength(1);
  });

  it("is given up though the pause was lifted before its run was seen to end, and its answer is found again", async () => {
    const { app, read, asked, looks } = await make();
    doOnceAfter(app, "start", async () => {
      await pauseOn(app, ON_SHOP);
      await liftPauseOn(app, ON_SHOP);
    });
    await expect(read()).rejects.toBeInstanceOf(WaitGivenUp);
    const before = await looks();
    await read();
    expect(asked()).toHaveLength(1);
    expect(await looks()).toHaveLength(before.length + 1);
  });

  it("goes on when it is another project that is paused", async () => {
    const { app, read, asked } = await make();
    doOnceAfter(app, "resume", () => pauseOn(app, ON_BLOG));
    await read();
    expect(asked()).toHaveLength(1);
  });
});

describe("the second question of a reading of the issues, under a pause", () => {
  const AFTER_THE_FIRST_RUN = 1;
  const [FIRST, SECOND] = BOTH_RUNS;
  const issueTooLong = () => firstIssueTooLong(requests({ 1: SHORTER }));

  async function expectBothAnswersKept({ read, looks, answerOf }: ReturnType<typeof issueTooLong>) {
    expect(await read()).toEqual({ problems: [] });
    expect((await answerOf(1))?.answer).toMatchObject({ request: `${SHORTER}${REFERENCE}` });
    expect((await looks()).filter(({ issues }) => issues?.kind === "read")).toHaveLength(1);
  }

  it("is ended when it is given, keeps no answer, and is asked again alone under the same name", async () => {
    const under = issueTooLong();
    const { app, read, runs, looks } = under;
    const { onPropose } = app.world;
    app.world.onPropose = (request) => (isSecondQuestion(request) ? waitForEver() : onPropose(request));
    const reading = expect(read()).rejects.toBeInstanceOf(WaitGivenUp);
    await until(() => runs().length === 2);
    const before = await looks();
    expect((await pauseAndEndWorkOn(app, ON_SHOP)).ended).toBe(1);
    await reading;
    expect(await looks()).toEqual(before);

    app.world.onPropose = onPropose;
    await liftPauseOn(app, ON_SHOP);
    await expectBothAnswersKept(under);
    expect(runs()).toEqual([FIRST, SECOND, SECOND]);
  });

  it("is not asked when the pause comes right before it, and is asked once the pause is over", async () => {
    const under = issueTooLong();
    const { app, read, runs } = under;
    doOnceAfter(app, "resume", () => pauseOn(app, ON_SHOP), AFTER_THE_FIRST_RUN);
    await expect(read()).rejects.toBeInstanceOf(WaitGivenUp);
    expect(runs()).toEqual([FIRST]);
    await liftPauseOn(app, ON_SHOP);
    await expectBothAnswersKept(under);
    expect(runs()).toEqual(BOTH_RUNS);
  });

  it.each(["resume", "start"] as const)(
    "is given up though the pause was lifted before its %s was answered, and is found or asked again",
    async (call) => {
      const under = issueTooLong();
      const { app, read, runs } = under;
      const pauseForMoment = async () => {
        await pauseOn(app, ON_SHOP);
        await liftPauseOn(app, ON_SHOP);
      };
      doOnceAfter(app, call, pauseForMoment, AFTER_THE_FIRST_RUN);
      await expect(read()).rejects.toBeInstanceOf(WaitGivenUp);
      await expectBothAnswersKept(under);
      expect(runs()).toEqual(BOTH_RUNS);
    },
  );
});
