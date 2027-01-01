import { describe, expect, it } from "vitest";
import { sequentialIds } from "../../testing/clocks.ts";
import { first, second, third } from "../../testing/entry-line.ts";
import {
  askThirdFirstAndSecond,
  commitSent,
  giveCommand,
  readLine,
  recordLastRoundToldStuck,
  recordRoundSent,
  recordStuckRoundWentOn,
  streamsWaiting,
} from "../../testing/rounds-asked.ts";

async function sendThirdAndFirst() {
  const shop = await askThirdFirstAndSecond();
  const { app, clock } = shop;
  const ofThird = await recordRoundSent(app, third, commitSent("a"));
  clock.advance(500);
  const ofFirst = await recordRoundSent(app, first, commitSent("b"));
  return {
    app,
    clock,
    sentOfThird: { round: ofThird, commit: commitSent("a"), sentAt: 1_000 },
    sentOfFirst: { round: ofFirst, commit: commitSent("b"), sentAt: 1_500 },
  };
}

describe("a round that was sent and that the log says is told stuck", () => {
  it("is neither among the sent that hold the line nor among the waiting, and the others stay as they were", async () => {
    const { app, sentOfFirst, sentOfThird } = await sendThirdAndFirst();
    const before = await readLine(app);
    expect(before.waiting.map(({ stream }) => stream)).toEqual([second]);
    expect(before.sent).toEqual([sentOfThird, sentOfFirst]);

    await recordLastRoundToldStuck(app, third);
    expect(await readLine(app)).toEqual({ waiting: before.waiting, sent: [sentOfFirst] });
    await recordLastRoundToldStuck(app, first);
    expect(await readLine(app)).toEqual({ waiting: before.waiting, sent: [] });
  });

  it("is among the sent again once it went on, with its commit and the instant it was sent, until it is told stuck anew", async () => {
    const { app, clock, sentOfFirst, sentOfThird } = await sendThirdAndFirst();
    await recordLastRoundToldStuck(app, third);
    clock.advance(500);
    await recordStuckRoundWentOn(app, third);
    expect((await readLine(app)).sent).toEqual([sentOfThird, sentOfFirst]);
    await recordLastRoundToldStuck(app, third);
    expect((await readLine(app)).sent).toEqual([sentOfFirst]);
  });

  it("stays out when its stream is cancelled while its effect is pending", async () => {
    const { app, sentOfFirst } = await sendThirdAndFirst();
    await recordLastRoundToldStuck(app, third);
    await giveCommand(app, third, { type: "CancelStream" });
    expect((await readLine(app)).sent).toEqual([sentOfFirst]);
    expect(await streamsWaiting(app)).toEqual([second]);
  });

  it("is read the same by the next boros", async () => {
    const { app } = await sendThirdAndFirst();
    await recordLastRoundToldStuck(app, third);
    const line = await readLine(app);
    expect(line.sent).toHaveLength(1);
    expect(await readLine({ ...app, ids: sequentialIds("next") })).toEqual(line);
  });
});
