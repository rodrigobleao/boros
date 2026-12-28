import { EffectIdSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DONE } from "../../testing/endings.ts";
import { type FakeWorld, NO_REPLAN_POLICY } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import {
  endStopOfQueue,
  ofBlog,
  planInBlog,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import {
  answerNamingRule,
  CODE,
  CODE_WITH_ALL_CHANGED,
  eventBodiesOf,
  installWithFirstVersion,
  letEveryRunNameRule,
  REVIEW_SKILL,
  RULE_FILE,
  resumptionsOf,
  startBorosAndWork,
  THE_RULE,
} from "../../testing/versions-of-boros.ts";
import { workUntilTold } from "../front.ts";

function gateNamesRuleUntilMended(world: FakeWorld) {
  const fault = { mended: false };
  world.onRun = ({ step }) => (step === 0 || fault.mended ? DONE : answerNamingRule("blocked"));
  return fault;
}

describe("a stream that a part of boros stopped, once a version that changed that part starts", () => {
  it("is taken up once, by boros itself, at its step and with its first attempt, and goes on to the trunk", async () => {
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion();
    const fault = gateNamesRuleUntilMended(world);
    const before = processUnder(stoppedUnder);
    await plan(before, stream, twoSteps);
    await startBorosAndWork(before);
    expect(await statusOf(before, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      causeLiesIn: { kind: "boros", part: THE_RULE },
      borosCommit: stoppedUnder,
      at: { step: 1, attempt: 2 },
    });
    const eventsBefore = (await eventBodiesOf(before, stream)).length;

    fault.mended = true;
    const running = code.commit({ ...CODE, [RULE_FILE]: "refuse most comments\n" }, stoppedUnder);
    const after = processUnder(running);
    await startBorosAndWork(after);

    expect((await eventBodiesOf(after, stream)).slice(eventsBefore, eventsBefore + 2)).toMatchObject([
      { type: "StreamResumed", newVersion: { borosCommit: running, part: THE_RULE } },
      { type: "RunStarted", step: 1, attempt: 1 },
    ]);
    expect(await statusOf(after, stream)).toMatchObject({ status: "merged" });
    await startBorosAndWork(processUnder(running));
    expect((await resumptionsOf(after, stream)).map(({ meta }) => meta.actor)).toEqual([{ kind: "system" }]);
  });

  it("is taken up as well when the brief of its reviews stopped it, by a change of one file of that brief", async () => {
    const reviewed = PolicySchema.parse({ ...NO_REPLAN_POLICY, review: { fromTier: "T0", maxRounds: 1 } });
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion(reviewed);
    const finding = {
      path: "src/model.ts",
      problem: "It has no doc comment.",
      evidence: "src/model.ts:1 has none.",
      partOfBoros: { kind: "brief", name: "review" },
    } as const;
    world.onReview = () => ({ verdict: "reject", findings: [finding] });
    const before = processUnder(stoppedUnder);
    await plan(before, stream, oneStep);
    await startBorosAndWork(before);
    expect(await statusOf(before, stream)).toMatchObject({ reason: "review_not_converging" });

    world.onReview = () => ({ verdict: "approve", findings: [] });
    const after = processUnder(code.commit({ ...CODE, [REVIEW_SKILL]: "ask for tests\n" }, stoppedUnder));
    await startBorosAndWork(after);

    expect(await resumptionsOf(after, stream)).toHaveLength(1);
    expect(await statusOf(after, stream)).toMatchObject({ status: "merged" });
  });

  it("stays stopped when it stops again for the same cause and the same version starts again, until a later one changes the part", async () => {
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion();
    letEveryRunNameRule(world);
    const before = processUnder(stoppedUnder);
    await plan(before, stream, oneStep);
    await startBorosAndWork(before);
    const second = code.commit({ ...CODE, [RULE_FILE]: "still wrong\n" }, stoppedUnder);
    await startBorosAndWork(processUnder(second));
    const stoppedAgain = await eventBodiesOf(before, stream);
    expect(stoppedAgain.at(-1)).toMatchObject({ type: "StreamParked", borosCommit: second });
    expect(await resumptionsOf(before, stream)).toHaveLength(1);
    const askedUntilThen = code.asked.length;

    await startBorosAndWork(processUnder(second));
    expect(await eventBodiesOf(before, stream)).toStrictEqual(stoppedAgain);
    expect(code.asked).toHaveLength(askedUntilThen);

    await startBorosAndWork(processUnder(code.commit({ ...CODE, [RULE_FILE]: "mended\n" }, second)));
    expect(await resumptionsOf(before, stream)).toHaveLength(2);
  });

  it("is looked for in every project that boros works on, before the entry point gets its moment, and only once", async () => {
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion();
    letEveryRunNameRule(world);
    const before = withBlogBesideShop(processUnder(stoppedUnder));
    await plan(before, stream, oneStep);
    await planInBlog(before);
    await startBorosAndWork(before);
    const after = withBlogBesideShop(processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder)));
    const seen: string[] = [];
    let waits = 0;

    await workUntilTold(after, {
      before: async () => {
        for (const id of [stream, ofBlog]) seen.push((await statusOf(after, id)).status);
      },
      wait: () => ++waits < 3,
    });

    expect(seen).toEqual(["ready", "ready"]);
    expect(code.asked).toHaveLength(1);
    for (const id of [stream, ofBlog]) expect(await resumptionsOf(after, id)).toHaveLength(1);
  });

  it("is looked for once the work that a dead boros left under way is ended", async () => {
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion();
    letEveryRunNameRule(world);
    const before = processUnder(stoppedUnder);
    await plan(before, stream, oneStep);
    await startBorosAndWork(before);
    const ref = { stream, id: EffectIdSchema.parse("an-effect-that-is-gone") };
    world.left = [{ kind: "gates", ref }];
    const leftWhenAsked: unknown[] = [];
    code.onAsk = async () => leftWhenAsked.push(await world.list());
    await startBorosAndWork(processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder)));

    expect(leftWhenAsked).toEqual([[]]);
    expect(world.stopped).toEqual([{ kind: "gates", ref }]);
  });

  it("waits like any other while the queue of its project is stopped, and starts once the stop is over", async () => {
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion();
    letEveryRunNameRule(world);
    const before = processUnder(stoppedUnder);
    await plan(before, stream, oneStep);
    await startBorosAndWork(before);
    await stopQueue(before);
    world.onRun = () => DONE;
    const asked = [...world.log];
    const after = processUnder(code.commit(CODE_WITH_ALL_CHANGED, stoppedUnder));
    await startBorosAndWork(after);

    expect((await eventBodiesOf(after, stream)).at(-1)).toMatchObject({ type: "StreamResumed" });
    expect(await statusOf(after, stream)).toMatchObject({ status: "ready" });
    expect(world.log).toEqual(asked);

    await endStopOfQueue(after);
    await startBorosAndWork(after);
    expect(await statusOf(after, stream)).toMatchObject({ status: "merged" });
    expect(await resumptionsOf(after, stream)).toHaveLength(1);
  });
});
