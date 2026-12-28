import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { answerPlanning, carryingAtMost, firstTwoSteps } from "../../testing/divided.ts";
import { NO_REPLAN_POLICY, type TestApplication } from "../../testing/fakes.ts";
import {
  COUNTED,
  DAY,
  id,
  measured,
  NOTHING,
  opened,
  PARKED,
  proposal,
  REFUSED,
} from "../../testing/proposing.ts";
import { statusOf, until } from "../../testing/requests.ts";
import { propose } from "../propose.ts";

const one = proposal("one", [PARKED]);
const two = proposal("two", [REFUSED]);
const three = proposal("three", [COUNTED]);
const own = id("improve-one");
const PARTS = [id("improve-one-1"), id("improve-one-2")];

async function openOwnRequestToBeDivided(bounds: { readonly perDay: number; readonly open: number }) {
  const { app, project, asked } = await measured(bounds, [one], carryingAtMost(1, NO_REPLAN_POLICY));
  answerPlanning(app, firstTwoSteps);
  expect(await propose(app, project)).toEqual(opened("improve-one"));
  const proposeNext = (...proposals: unknown[]) => {
    app.world.onPropose = () => ({ proposals });
    return propose(app, project);
  };
  return { app, asked, proposeNext };
}

async function divideWhileItsFirstPartWorks(app: TestApplication): Promise<void> {
  app.world.onRun = () => new Promise(() => {});
  void runUntilIdle(app);
  await until(async () => (await statusOf(app, PARTS[0] ?? own)).status === "running");
  expect((await statusOf(app, own)).status).toBe("divided");
}

describe("a request that boros made for itself and that was divided", () => {
  it("is one of the requests of the day, however many parts it has", async () => {
    const { app, proposeNext } = await openOwnRequestToBeDivided({ perDay: 2, open: 4 });
    await runUntilIdle(app);
    for (const part of PARTS) expect((await statusOf(app, part)).status).toBe("merged");

    expect((await proposeNext(two, three)).opened).toEqual([id("improve-two")]);
    expect(await proposeNext(three)).toEqual(NOTHING);
  });

  it("is no open work of its own, while each of its parts with work ahead is", async () => {
    const roomForOneMore = await openOwnRequestToBeDivided({ perDay: 6, open: 3 });
    await divideWhileItsFirstPartWorks(roomForOneMore.app);
    expect((await roomForOneMore.proposeNext(two, three)).opened).toEqual([id("improve-two")]);

    const noRoom = await openOwnRequestToBeDivided({ perDay: 6, open: 2 });
    await divideWhileItsFirstPartWorks(noRoom.app);
    expect(await noRoom.proposeNext(two, three)).toEqual(NOTHING);
  });

  it("does not have a look that opened nothing taken again that day because its parts were opened", async () => {
    const { app, asked, proposeNext } = await openOwnRequestToBeDivided({ perDay: 6, open: 4 });
    expect(await proposeNext()).toEqual(NOTHING);
    await runUntilIdle(app);
    expect((await statusOf(app, own)).status).toBe("divided");

    expect(await proposeNext(two)).toEqual(NOTHING);
    expect(asked().map(({ run }) => run.id)).toEqual([`propose-${DAY}-0-1`, `propose-${DAY}-1-1`]);
  });
});
