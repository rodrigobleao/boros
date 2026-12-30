import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan } from "../../testing/requests.ts";
import { summaryOf } from "../summary.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const at = (ms: number) => InstantSchema.parse(ms);

describe("the checks that changed their mind in a summary", () => {
  it("are in the order they first refused, whatever the order of the streams", async () => {
    const clock = handClock(5_000);
    const app = testApplication({ clock });
    const refusing: string[] = ["tests"];
    app.world.onGates = () => {
      const gate = refusing.shift();
      return gate === undefined ? { kind: "passed" } : { kind: "failed", gate, detail: "flaky" };
    };
    await plan(app, id("early"), oneStep);
    await runUntilIdle(app);
    clock.advance(1_000);
    refusing.push("lint");
    await plan(app, id("late"), oneStep);
    await runUntilIdle(app);

    const histories = [await historyOf(app, id("late")), await historyOf(app, id("early"))];
    expect(summaryOf(histories, at(0), at(1_000_000)).checksThatChangedTheirMind).toEqual([
      { gate: "tests", times: 1, streams: [id("early")] },
      { gate: "lint", times: 1, streams: [id("late")] },
    ]);
  });
});
