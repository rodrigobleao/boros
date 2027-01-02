import { BYTES_PER_GIGABYTE, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../../agent/closing.ts";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  START_OF_INTERVIEWS,
  uncoveredAnswer,
  WHY_UNCOVERED,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { ROOMY_BYTES } from "../../testing/disk.ts";
import { TEST_POLICY, TEST_PROJECT } from "../../testing/fakes.ts";
import { until } from "../../testing/requests.ts";
import { answerInterview } from "../interview.ts";

const OWN = { runtime: "fake", model: "the-interviewer" };
const OTHER_MODEL = { runtime: "fake", model: "the-stand-in" };
const ELSEWHERE = { runtime: "elsewhere", model: "a-third" };

const routedTo = (interview: object) =>
  PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, interview } });

const afterMinutes = (minutes: number) => START_OF_INTERVIEWS + minutes * MS_PER_MINUTE;

const putOff = (untilMinutes?: number, model?: string) => ({
  kind: "postponed",
  why: "You've hit your limit",
  ...(untilMinutes === undefined ? {} : { until: afterMinutes(untilMinutes) }),
  ...(model === undefined ? {} : { model }),
});

describe("an interview whose runtime takes no work", () => {
  it("ends at once with until when, keeps what its run consumed and leaves nothing open", async () => {
    const { app, ask, asked, answerInTurn, kept } = interviewToAsk({ policy: routedTo(OWN) });
    answerInTurn(putOff(3));
    expect(await ask()).toEqual({ kind: "held", until: afterMinutes(3) });
    expect(asked()).toHaveLength(1);
    expect(await kept()).toMatchObject({ kind: "unanswered", runs: [{ run: "interview-orders-1" }] });
    expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
  });

  it("asks the route that the policy names for while its own is held, and keeps that one as who answered", async () => {
    const policy = routedTo({ ...OWN, whileHeld: OTHER_MODEL });
    const { ask, asked, answerInTurn } = interviewToAsk({ policy });
    answerInTurn(putOff(3, OWN.model), coveredAnswer());
    expect(await ask()).toMatchObject({ kind: "answered", answer: { route: OTHER_MODEL } });
    expect(asked().map(({ route, attempt }) => [route, attempt])).toEqual([
      [OWN, 1],
      [OTHER_MODEL, 2],
    ]);
  });

  it.each([
    ["its own", 2, 5],
    ["the other", 5, 2],
  ])("says when the first of its two routes takes work, when both are held: %s", async (_, own, other) => {
    const policy = routedTo({ ...OWN, whileHeld: OTHER_MODEL });
    const { ask, asked, answerInTurn } = interviewToAsk({ policy });
    answerInTurn(putOff(own, OWN.model), putOff(other, OTHER_MODEL.model));
    expect(await ask()).toEqual({ kind: "held", until: afterMinutes(2) });
    expect(asked()).toHaveLength(2);
  });

  it("says the pause of the policy when its runtime names no instant, and is asked anew afterwards", async () => {
    const { ask, asked, answerInTurn } = interviewToAsk({ policy: routedTo(OWN) });
    answerInTurn(putOff(), coveredAnswer());
    const retryMinutes = TEST_POLICY.quota.retryMinutes;
    expect(await ask()).toEqual({ kind: "held", until: afterMinutes(retryMinutes) });
    expect(asked()).toHaveLength(1);
    expect(await ask()).toMatchObject({ kind: "answered" });
    expect(asked()).toHaveLength(2);
  });

  it("asks a route once in an interview, also when its runtime names an instant that has passed", async () => {
    const policy = routedTo({ ...OWN, whileHeld: OTHER_MODEL });
    const { app, ask, asked } = interviewToAsk({ policy });
    app.world.onInterview = ({ route: { model } }) => putOff(-1, model);
    expect(await ask()).toEqual({ kind: "held", until: afterMinutes(1) });
    expect(asked().map(({ route }) => route)).toEqual([OWN, OTHER_MODEL]);
  });

  it("finds the run that was put off again, waits for its hold, and then asks the same route", async () => {
    const { ask, asked, answerInTurn, clock, kept } = interviewToAsk({ policy: routedTo(OWN) });
    answerInTurn(putOff(3), coveredAnswer());
    await ask();
    clock.advance(3 * MS_PER_MINUTE - 1);
    expect(await ask()).toEqual({ kind: "held", until: afterMinutes(3) });
    expect(asked()).toHaveLength(1);
    clock.advance(1);
    expect(await ask()).toMatchObject({ kind: "answered", answer: { route: OWN } });
    expect(asked()).toHaveLength(2);
    expect(await kept()).toMatchObject({
      runs: [{ run: "interview-orders-1", keptAt: START_OF_INTERVIEWS }, { run: "interview-orders-2" }],
    });
  });

  it("tells a refused answer back on the other route, in its session only within one runtime", async () => {
    for (const [whileHeld, model, session] of [
      [OTHER_MODEL, OWN.model, "session-of-interview-orders-1"],
      [ELSEWHERE, undefined, undefined],
    ] as const) {
      const { ask, asked, answerInTurn } = interviewToAsk({ policy: routedTo({ ...OWN, whileHeld }) });
      answerInTurn(uncoveredAnswer(), putOff(3, model), coveredAnswer());
      expect(await ask()).toMatchObject({ kind: "answered", answer: { route: whileHeld } });
      expect(asked().map(({ route }) => route)).toEqual([OWN, OWN, whileHeld]);
      expect(asked()[2]?.session).toBe(session);
      expect(asked()[2]?.brief.followUp).toContain(WHY_UNCOVERED);
    }
  });

  it("tells a runtime that does not open and a model that is missing as troubles", async () => {
    const unopened = interviewToAsk({ policy: routedTo(OWN) });
    unopened.answerInTurn({ kind: "postponed", why: "spawn ENOENT", unopened: true });
    await unopened.ask();
    expect(unopened.troubles.ofRuntimes.at(-1)).toMatchObject({
      about: "the runtime fake",
      wrong: [expect.stringContaining("spawn ENOENT")],
    });
    const missing = interviewToAsk({ policy: routedTo(OWN) });
    missing.answerInTurn({ ...putOff(3, OWN.model), modelMissing: true });
    await missing.ask();
    expect(missing.troubles.ofModels.at(-1)).toMatchObject({
      wrong: [expect.stringContaining("`routes.interview`")],
    });
  });
});

describe("an interview whose run gives no answer", () => {
  it.each(["failed", "invalid_request"])(
    "ends with the reason of a run that ended as %s, which is kept and not asked again",
    async (kind) => {
      const { app, ask, asked, answerInTurn, kept } = interviewToAsk();
      answerInTurn({ kind, why: "The model went away." }, coveredAnswer());
      const why = "The interview ended without the answer that was asked. The model went away.";
      expect(await ask()).toEqual({ kind: "unanswered", why });
      expect(await ask()).toEqual({ kind: "unanswered", why });
      expect(asked()).toHaveLength(1);
      expect(await kept()).toMatchObject({
        kind: "unanswered",
        runs: [{ run: "interview-orders-1", usage: app.world.usage }],
      });
      expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
    },
  );

  it("ends with what failed when the trunk cannot be read, and is asked when it can again", async () => {
    const { app, ask, asked } = interviewToAsk();
    const { trunkHead } = app.world;
    app.world.trunkHead = async () => {
      throw new Error("The remote is away.");
    };
    expect(await ask()).toEqual({
      kind: "unanswered",
      why: "The interview ended without the answer that was asked. The remote is away.",
    });
    expect(asked()).toEqual([]);
    app.world.trunkHead = trunkHead;
    expect(await ask()).toMatchObject({ kind: "answered" });
  });

  it("gives its wait up when boros closes, and the next one takes the answer of that run", async () => {
    const { app, ask, asked, kept } = interviewToAsk();
    const answered = Promise.withResolvers<object>();
    app.world.onInterview = () => answered.promise;
    const closing = new Closing();
    const asking = { kind: "command", interview: INTERVIEW, command: COMMAND } as const;
    const waiting = answerInterview(giveUpLongWaitsOnClosing(app, closing), TEST_PROJECT, asking);
    await until(() => asked().length === 1);
    closing.beginClosing();
    await expect(waiting).rejects.toBeInstanceOf(WaitGivenUp);
    expect(await kept()).toEqual({ kind: "none" });

    const again = ask();
    answered.resolve(coveredAnswer());
    expect(await again).toMatchObject({ kind: "answered" });
    expect(asked()).toHaveLength(1);
  });
});

describe("an interview while the disk of the data folder is short", () => {
  const SHORT = {
    kind: "unanswered",
    why: `The interview ended without the answer that was asked. The disk of the data folder has 1 GB free, under the floor of ${TEST_POLICY.disk.floorGigabytes} GB of the policy: no run starts until there is room again.`,
  };

  it("starts no run and reads no remote, says so, and is asked once there is room", async () => {
    const { ask, asked, disk, kept, trunkReads } = interviewToAsk();
    disk.free = BYTES_PER_GIGABYTE;
    expect(await ask()).toEqual(SHORT);
    expect(asked()).toEqual([]);
    expect(trunkReads()).toBe(0);
    expect(await kept()).toEqual({ kind: "none" });
    disk.free = ROOMY_BYTES;
    expect(await ask()).toMatchObject({ kind: "answered" });
  });

  it("takes the answer of a run that started before, and starts no second one", async () => {
    const { app, ask, asked, disk } = interviewToAsk();
    app.world.onInterview = ({ attempt }) => {
      disk.free = BYTES_PER_GIGABYTE;
      return attempt === 1 ? uncoveredAnswer() : coveredAnswer();
    };
    expect(await ask()).toEqual(SHORT);
    expect(asked()).toHaveLength(1);
    disk.free = ROOMY_BYTES;
    expect(await ask()).toMatchObject({ kind: "answered" });
    expect(asked()).toHaveLength(2);
  });
});
