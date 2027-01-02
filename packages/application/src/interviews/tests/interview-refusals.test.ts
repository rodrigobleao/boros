import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  uncoveredAnswer,
  WHY_UNCOVERED,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { open } from "../../testing/requests.ts";
import { answerInterview } from "../interview.ts";

const SECOND_ANSWER_OF_NO_SHAPE = { asks: "dance" };

describe("an answer of an interview that is refused", () => {
  it("is told back once, to a second run in the session of the first, whose answer is kept", async () => {
    const { app, ask, asked, answerInTurn, kept, trunkReads } = interviewToAsk();
    answerInTurn(uncoveredAnswer(), coveredAnswer());
    const outcome = await ask();
    expect(outcome).toMatchObject({
      kind: "answered",
      answer: { shown: expect.stringContaining("  consumed: 2200 tokens, $0.02, in 2 runs\n") },
    });
    const [first, second, ...others] = asked();
    expect(others).toEqual([]);
    expect(first).not.toHaveProperty("session");
    expect(second).toMatchObject({
      run: { stream: "shop", id: "interview-orders-2" },
      attempt: 2,
      route: first?.route,
      session: "session-of-interview-orders-1",
      instructions: COMMAND,
    });
    expect(second?.brief.followUp).toContain(WHY_UNCOVERED);
    expect(second?.brief.opening).toContain(WHY_UNCOVERED);
    expect(second?.brief.opening).toContain(first?.brief.opening);
    expect(await kept()).toMatchObject({
      kind: "readable",
      runs: [{ run: "interview-orders-1" }, { run: "interview-orders-2" }],
    });
    expect(trunkReads()).toBe(1);
    expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
  });

  it("is told back to a second run that starts anew when the first left no session", async () => {
    const { app, answerInTurn, asked } = interviewToAsk();
    answerInTurn(uncoveredAnswer(), coveredAnswer());
    const { world } = app;
    const runtime = {
      resume: world.resume,
      listLostStarts: world.listLostStarts,
      findKeptSession: world.findKeptSession,
      start: async (request: Parameters<typeof world.start>[0]) => {
        const { ending, usage } = await world.start(request);
        return { ending, usage };
      },
    };
    const asking = { kind: "command", interview: INTERVIEW, command: COMMAND } as const;
    expect(await answerInterview({ ...app, runtime }, TEST_PROJECT, asking)).toMatchObject({
      kind: "answered",
    });
    expect(asked()).toHaveLength(2);
    expect(asked()[1]).not.toHaveProperty("session");
  });

  it("ends the interview with the second reason when it is refused twice, and no answer is kept", async () => {
    const { app, ask, asked, answerInTurn, kept } = interviewToAsk();
    answerInTurn(SECOND_ANSWER_OF_NO_SHAPE, uncoveredAnswer());
    const ended = { kind: "unanswered", why: WHY_UNCOVERED };
    expect(await ask()).toEqual(ended);
    expect(asked()[1]?.brief.followUp).toContain("What was wrong: asks (");
    expect(asked()).toHaveLength(2);
    const runs = [
      { run: "interview-orders-1", usage: app.world.usage },
      { run: "interview-orders-2", usage: app.world.usage },
    ];
    expect(await kept()).toMatchObject({ kind: "unanswered", runs });

    expect(await ask()).toEqual(ended);
    expect(asked()).toHaveLength(2);
    expect(await kept()).toMatchObject({ kind: "unanswered", runs });
    expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
  });

  it("is one that names a unit as a stream that the project got while its run was at work", async () => {
    const { app, ask, asked } = interviewToAsk();
    app.world.onInterview = async ({ attempt }) => {
      if (attempt > 1) return coveredAnswer({ units: [{ ...unitOf(coveredAnswer()), name: "sell-maps" }] });
      await open(app, StreamIdSchema.parse("export-orders"));
      return coveredAnswer();
    };
    expect(await ask()).toMatchObject({ kind: "answered" });
    expect(asked()[1]?.brief.followUp).toContain(
      "the unit export-orders becomes the stream export-orders, and the project has a stream of that name",
    );
  });
});

function unitOf({ units }: ReturnType<typeof coveredAnswer>) {
  const [unit] = units;
  if (unit === undefined) throw new Error("The answer has no unit.");
  return unit;
}

describe("the command of an interview that gave no answer", () => {
  it("is repeated by no reason, no trouble and no event", async () => {
    const { app, ask, answerInTurn, troubles, kept } = interviewToAsk();
    answerInTurn(uncoveredAnswer(), { kind: "postponed", why: "Not open.", unopened: true });
    const said: unknown[] = [await ask()];
    answerInTurn(undefined, undefined, uncoveredAnswer());
    said.push(await ask(), await ask(`${COMMAND}${" ".repeat(40_000)}`));
    said.push(troubles.ofRuntimes, troubles.ofModels, troubles.told, await kept(), await whatIsOpenIn(app));
    const words = COMMAND.toLowerCase()
      .split(" ")
      .filter((word) => word.length > 4);
    const written = JSON.stringify(said).toLowerCase();
    expect(written).toContain("held by no unit");
    expect(words.filter((word) => written.includes(word))).toEqual([]);
  });
});
