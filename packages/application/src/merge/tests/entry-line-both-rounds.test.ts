import { EffectIdSchema, EffectSchema, InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readOpenStreams } from "../../log/open-streams.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { first, second } from "../../testing/entry-line.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan } from "../../testing/requests.ts";
import { CheckOnTrunkSchema } from "../check-on-trunk.ts";
import { readWhatEntryLineHolds } from "../entry-line.ts";

const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };

async function readBothReadyToEnter() {
  const app = testApplication({ clock: handClock() });
  app.world.onIntegrate = () => {
    throw new Error("The remote did not answer.");
  };
  await plan(app, first, oneStep);
  await plan(app, second, oneStep);
  await runUntilIdle(app);
  return app.store.transaction((tx) => readOpenStreams(tx));
}

describe("the second stream in the line, with one of its two rounds begun", () => {
  it.each([
    { when: "its unheld gates began", kind: "RunGates", purpose: "entry", isBack: false, behind: first },
    {
      when: "its unheld gates began before it went away for a red trunk",
      kind: "RunGates",
      purpose: "entry",
      isBack: true,
      behind: second,
    },
    {
      when: "the forge is asked again since it came back from a red trunk",
      kind: "AwaitChecks",
      purpose: "integration",
      isBack: true,
      behind: first,
    },
  ])("leaves $behind behind when $when", async ({ kind, purpose, isBack, behind }) => {
    const open = await readBothReadyToEnter();
    expect(open.map(({ state }) => state.status)).toEqual(["integrating", "integrating"]);
    const begun = {
      id: EffectIdSchema.parse("begun"),
      stream: second,
      origin,
      effect: EffectSchema.parse({ kind, ask: 3, purpose }),
      retryAt: InstantSchema.parse(0),
    };
    const passed = CheckOnTrunkSchema.parse({
      kind: "passed",
      ...origin,
      trunk: FakeWorld.commit(0),
      gate: "static",
      timesAsked: 1,
      waiting: [],
      returned: isBack ? [begun.id] : [],
    });
    const tx = { checksOnTrunkOf: async () => [passed], knownOfEntryBatchIn: () => undefined };

    const held = await readWhatEntryLineHolds(tx, open, [begun], new Set(), new Set(), TEST_POLICY);
    expect(held.behind).toEqual(new Set([behind]));
  });
});
