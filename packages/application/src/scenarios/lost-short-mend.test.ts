import { expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { handClock } from "../testing/clocks.ts";
import { testApplication } from "../testing/fakes.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { SHORT_MENDS_OF_TWO_LINES, shopRefusedOverLines } from "../testing/refused-over-lines.ts";
import { plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

it("a short mend that was lost goes on in its folder, and both briefs name the lines again", async () => {
  const shop = shopRefusedOverLines("stays");
  const { world } = shop;
  const actAsShop = world.onRun;
  let isLost = false;
  world.onRun = (request) => {
    if (request.attempt === 1 || isLost) return actAsShop(request);
    isLost = true;
    world.processesLeft.loseStart({ kind: "run", ref: request.run }, { ending: { kind: "not_known" } });
    throw new Error("The run ended without a report.");
  };
  const clock = handClock();
  const app = testApplication({
    ...shop,
    clock,
    project: PROJECT_CHECKED_ONCE_WHOLE,
    policy: SHORT_MENDS_OF_TWO_LINES,
  });
  await plan(app, stream, twoSteps);
  await runPastPauses(app, clock);

  expect((await statusOf(app, stream)).status).toBe("merged");
  const [lost, again] = runsOfSteps(app).slice(2);
  expect(again?.run).toEqual(lost?.run);
  const cutShort =
    "An earlier run of this step was cut short. Part of its work may be in this folder: look at what changed before you go on.";
  expect(lost?.brief.opening).not.toContain(cutShort);
  expect(again?.brief.opening).toContain(cutShort);
  expect(again?.brief.opening).toContain("- src/price.ts, line 3:");
  expect(again?.brief.followUp).toMatch(
    /^You were cut short, and may not have heard what you were asked last\.[^\n]*\n\nThe check mutation refused the change/,
  );
  expect(again?.brief.followUp).toContain("- src/price.ts, line 3:");
});
