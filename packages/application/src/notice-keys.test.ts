import { MAX_SUMMARY_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { NO_REPLAN_POLICY, testApplication } from "./testing/fakes.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { oneStep, plan, stream } from "./testing/requests.ts";

const KEY = ["gh", "p_", "Q7w".repeat(12)].join("");

function wordsThenKeyAt(keyStart: number): string {
  return `${"w".repeat(keyStart - 1)} ${KEY} and more words after it`;
}

describe("a notice of a stream whose words were cut where a key stands", () => {
  it("holds no piece of a key at the cut of the last words of a run", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onRun = () => ({ kind: "failed", why: wordsThenKeyAt(MAX_SUMMARY_CHARS - 20) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [notice] = app.world.notices;
    expect(notice).toMatchObject({ ending: "parked" });
    expect(notice?.detail).toContain("w  [cut]");
    expect(notice?.detail).not.toContain(KEY.slice(0, 8));
  });

  it("holds no piece of a key at the cut of why an effect failed", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onIntegrate = () => {
      throw new Error(wordsThenKeyAt(MAX_SUMMARY_CHARS - 20));
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    const [notice] = app.world.notices;
    expect(notice).toMatchObject({ ending: "parked", reason: "effect_failed" });
    expect(notice?.detail).toContain("w".repeat(10));
    expect(notice?.detail).not.toContain(KEY.slice(0, 8));
  });
});
