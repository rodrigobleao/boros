import { ProjectConfigSchema } from "@boros/application";
import { directoryOf, handClock, oneStep, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { expect, it } from "vitest";
import { COMMIT, stored, USAGE } from "../../testing/stored-events.ts";
import { overview } from "../commands.ts";

it("boros status says that a stream waits for the round that its short mend put off, with its place in the line", async () => {
  const project = ProjectConfigSchema.parse(TEST_PROJECT);
  const app = { ...testApplication({ clock: handClock() }), projects: directoryOf(project) };
  const where = { project: project.id, organization: project.organization };
  const events = [
    { type: "StreamPlanned", intent: "Sell books", plan: oneStep },
    { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
    { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "done" },
    { type: "GatesPassed", purpose: "step" },
    { type: "StepSealed", step: 0, commit: COMMIT },
    { type: "ChangeAssessed", head: COMMIT, tier: "T0", because: "only text", files: 1, lines: 1 },
    { type: "OwedRoundAwaited" },
  ].map((body, index) => stored(body, index + 1, where));
  await app.store.transaction((tx) => tx.append(events));
  const waiting =
    "waiting for the checks at the remote that its short mend put off, before the trunk, 1 of 1 in the line to the trunk";
  expect(await overview(app)).toEqual([expect.stringContaining(waiting)]);
});
