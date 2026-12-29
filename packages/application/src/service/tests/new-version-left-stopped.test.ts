import { type ParkReason, type Policy, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { TestApplication } from "../../testing/fakes.ts";
import {
  failFirstRunPastForecast,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
} from "../../testing/past-forecast.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { failed, historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { spoil, WHY_TOO_LONG } from "../../testing/unreadable.ts";
import {
  answerNamingRule,
  CODE,
  CODE_WITH_ALL_CHANGED,
  eventBodiesOf,
  installWithFirstVersion,
  kindOfTroubleToldBy,
  letEveryRunNameRule,
  RULE_FILE,
  resumptionsOf,
  startBorosAndWork,
  TWO_TRIES,
  troublesToldBy,
} from "../../testing/versions-of-boros.ts";
import { takeUpStreamsAfterNewVersion } from "../new-version.ts";

const other = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");

type StopWithNoPart = {
  readonly reason: ParkReason;
  readonly policy: Policy;
  readonly arrange: (app: TestApplication) => unknown;
};

const ABOUT_THE_CODE = "the code of this boros";
const troublesOfCodeToldBy = (app: TestApplication) =>
  troublesToldBy(app).filter(({ about }) => about === ABOUT_THE_CODE);

describe("a stream that a new version of boros leaves stopped", () => {
  async function stoppedByTheRule() {
    const installed = installWithFirstVersion();
    letEveryRunNameRule(installed.world);
    const before = installed.processUnder(installed.stoppedUnder);
    await plan(before, stream, oneStep);
    await startBorosAndWork(before);
    return { ...installed, before, bodies: await eventBodiesOf(before, stream) };
  }

  it("is one whose part the new version did not change", async () => {
    const { code, processUnder, stoppedUnder, bodies } = await stoppedByTheRule();
    const running = code.commit({ ...CODE_WITH_ALL_CHANGED, [RULE_FILE]: CODE[RULE_FILE] }, stoppedUnder);
    const after = processUnder(running);
    await startBorosAndWork(after);

    expect(code.asked).toEqual([{ stoppedUnder, running }]);
    expect(await eventBodiesOf(after, stream)).toStrictEqual(bodies);
  });

  it("is one that stopped under a commit that the running one did not grow from, as after a version was put back", async () => {
    const { code, processUnder, stoppedUnder, bodies } = await stoppedByTheRule();
    const beside = code.commit(CODE_WITH_ALL_CHANGED);
    const after = processUnder(beside);
    await startBorosAndWork(after);

    expect(code.asked).toEqual([{ stoppedUnder, running: beside }]);
    expect(await eventBodiesOf(after, stream)).toStrictEqual(bodies);
    expect(troublesOfCodeToldBy(after)).toEqual([{ about: ABOUT_THE_CODE, wrong: [] }]);
  });

  it("is any, and git is asked nothing, while it is not known which commit runs or under which one the stream stopped", async () => {
    const { code, processUnder, bodies, before } = await stoppedByTheRule();
    await startBorosAndWork(processUnder(undefined));
    expect(await eventBodiesOf(before, stream)).toStrictEqual(bodies);

    const unknown = installWithFirstVersion();
    letEveryRunNameRule(unknown.world);
    const nameless = unknown.processUnder(undefined);
    await plan(nameless, stream, oneStep);
    await startBorosAndWork(nameless);
    expect(await statusOf(nameless, stream)).toMatchObject({ causeLiesIn: { kind: "boros" } });
    const stopped = await eventBodiesOf(nameless, stream);
    await startBorosAndWork(unknown.processUnder(unknown.stoppedUnder));
    expect(await eventBodiesOf(nameless, stream)).toStrictEqual(stopped);
    expect([...code.asked, ...unknown.code.asked]).toEqual([]);
  });

  it("is one that its owner cancelled after a part of boros stopped it", async () => {
    const { code, processUnder, stoppedUnder, before } = await stoppedByTheRule();
    await tell(before, stream, { type: "CancelStream" });
    await startBorosAndWork(before);
    const cancelled = await eventBodiesOf(before, stream);
    expect(cancelled.at(-1)).toMatchObject({ type: "StreamParked", reason: "cancelled" });
    const after = processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder));
    await startBorosAndWork(after);

    expect(await eventBodiesOf(after, stream)).toStrictEqual(cancelled);
  });

  it("is one that its owner cancels while git is read, which no transaction of the store waits for", async () => {
    const { code, processUnder, stoppedUnder, bodies } = await stoppedByTheRule();
    const after = processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder));
    code.onAsk = () => tell(after, stream, { type: "CancelStream" });
    await startBorosAndWork(after);

    const added = (await eventBodiesOf(after, stream)).slice(bodies.length);
    expect(added).toMatchObject([{ type: "StreamParked", reason: "cancelled" }]);
  });

  it.each<StopWithNoPart>([
    {
      reason: "needs_authorization",
      policy: TWO_TRIES,
      arrange: ({ world }) => {
        world.onRun = () => answerNamingRule("done");
        world.onChange = () => ({ paths: [".env.production"], lines: 1 });
      },
    },
    {
      reason: "ended_by_analyst",
      policy: POLICY_WITH_ANALYST,
      arrange: async (app) => {
        await mergeStreamThatGivesForecast(app);
        app.world.onAnalyze = () => ({ answer: "end", why: "The work costs more than it is worth." });
        failFirstRunPastForecast(app.world);
        const spendPastForecast = app.world.onRun;
        app.world.onRun = (request) => {
          spendPastForecast(request);
          return answerNamingRule("blocked");
        };
      },
    },
    {
      reason: "attempts_exhausted",
      policy: TWO_TRIES,
      arrange: ({ world }) => {
        world.onRun = () => ({
          kind: "answered",
          answer: { status: "blocked", summary: "The prices are missing." },
        });
      },
    },
  ])(
    "is one that stopped as $reason with no part of boros as its cause",
    async ({ reason, policy, arrange }) => {
      const { code, processUnder, stoppedUnder } = installWithFirstVersion(policy);
      const before = processUnder(stoppedUnder);
      await arrange(before);
      await plan(before, stream, oneStep);
      await startBorosAndWork(before);
      const stopped = await eventBodiesOf(before, stream);
      expect(stopped.at(-1)).toMatchObject({ type: "StreamParked", reason });
      expect(stopped.at(-1)).not.toHaveProperty("causeLiesIn.part");
      const after = processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder));
      await startBorosAndWork(after);

      expect(await eventBodiesOf(after, stream)).toStrictEqual(stopped);
      expect(code.asked).toEqual([]);
    },
  );

  it("is one that an older boros stopped at the budget it then had, as its log still says", async () => {
    const { code, processUnder, stoppedUnder } = installWithFirstVersion();
    const after = processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder));
    const written = historyOfBodies(stream, [
      [1, planned()],
      [2, { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } }],
      [3, failed],
      [4, parked("The stream spent $82.57 of the $80.00 it may spend.", "budget_exhausted")],
    ]);
    await after.store.transaction((tx) => tx.append(written));
    await startBorosAndWork(after);

    expect(await statusOf(after, stream)).toMatchObject({ status: "parked", reason: "budget_exhausted" });
    expect(await historyOf(after, stream)).toStrictEqual(written);
    expect(code.asked).toEqual([]);
  });
});

describe("streams that parts of boros stopped, when one of them cannot be looked at", () => {
  async function stoppedUnderTwoVersions() {
    const { world, code, processUnder, stoppedUnder: first } = installWithFirstVersion();
    letEveryRunNameRule(world);
    await plan(processUnder(first), stream, oneStep);
    await startBorosAndWork(processUnder(first));
    const second = code.commit({ ...CODE, "a.ts": "2\n" }, first);
    for (const id of [other, third]) await plan(processUnder(second), id, oneStep);
    await startBorosAndWork(processUnder(second));
    code.asked.length = 0;
    const running = code.commit(CODE_WITH_ALL_CHANGED, second);
    return { code, processUnder, first, second, running };
  }

  it("asks git once for the ones that stopped under one version, and takes up the ones that git answers for", async () => {
    const { code, processUnder, first, second, running } = await stoppedUnderTwoVersions();
    const answer = code.pathsChangedInBoros.bind(code);
    code.pathsChangedInBoros = (stoppedUnder, now) => {
      code.failing = stoppedUnder === first ? "The disk is gone." : undefined;
      return answer(stoppedUnder, now);
    };
    const after = processUnder(running);
    await startBorosAndWork(after);

    expect(code.asked).toEqual([
      { stoppedUnder: first, running },
      { stoppedUnder: second, running },
    ]);
    expect(troublesOfCodeToldBy(after)).toEqual([
      {
        about: ABOUT_THE_CODE,
        wrong: [
          `What changed in boros between the commit ${first} and ${running}, which runs now, could not be read, and the streams that a part of boros stopped under the first one stay stopped until boros starts again. The disk is gone.`,
        ],
      },
    ]);
    expect(kindOfTroubleToldBy(after, ABOUT_THE_CODE)).toBe("ended");
    const taken = async (id: StreamId) => (await resumptionsOf(after, id)).length;
    expect([await taken(stream), await taken(other), await taken(third)]).toEqual([0, 1, 1]);

    code.pathsChangedInBoros = answer;
    code.failing = undefined;
    await startBorosAndWork(processUnder(running));
    expect([await taken(stream), await taken(other), await taken(third)]).toEqual([1, 1, 1]);
  });

  it("tells of a log that cannot be read, and takes up the others", async () => {
    const { processUnder, running } = await stoppedUnderTwoVersions();
    const after = processUnder(running);
    await spoil(after.store, stream);
    await takeUpStreamsAfterNewVersion(after);

    expect(troublesToldBy(after)).toMatchObject([
      { about: `the log of the stream ${stream}`, wrong: [expect.stringContaining(WHY_TOO_LONG)] },
      { about: ABOUT_THE_CODE, wrong: [] },
    ]);
    for (const id of [other, third]) expect(await resumptionsOf(after, id)).toHaveLength(1);
  });

  it("takes each up once when two processes of one version look at the same time", async () => {
    const { processUnder, running } = await stoppedUnderTwoVersions();
    const [one, two] = [processUnder(running), processUnder(running)];
    await Promise.all([takeUpStreamsAfterNewVersion(one), takeUpStreamsAfterNewVersion(two)]);

    for (const id of [stream, other, third]) expect(await resumptionsOf(one, id)).toHaveLength(1);
  });
});
