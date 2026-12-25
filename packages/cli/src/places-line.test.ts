import { summaryOver } from "@boros/application";
import {
  oneStep,
  plan,
  policyWatchingMachine,
  stream,
  TEST_POLICY,
  TEST_PROJECT,
  TurningMachineGauge,
  testApplication,
} from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { overview, status } from "./commands.ts";
import { summaryLines, summaryLinesWithPlaces } from "./summary.ts";

const WATCHING = policyWatchingMachine(2, 5);

describe("the line of the places open", () => {
  it.each([
    [
      "sets no limit",
      TEST_POLICY,
      "overLoadLimit",
      "places: 2 of 2 open. The policy sets no limit on the load or the free memory of the machine, so the highest number is open.",
    ],
    [
      "has limits that the machine is within",
      WATCHING,
      "underLimits",
      "places: 5 of 5 open. The machine is within the limits of the policy: its load is about 3, and about 4000 MB of its memory are free.",
    ],
    [
      "has a limit that the load is over",
      WATCHING,
      "overLoadLimit",
      "places: 2 of 5 open. Held at 2 because the load of the machine, about 9, is over the limit of 8 of the policy.",
    ],
    [
      "has a floor that the free memory is under",
      WATCHING,
      "underMemoryFloor",
      "places: 2 of 5 open. Held at 2 because about 1900 MB of the memory of the machine are free, under the floor of 2000 MB of the policy.",
    ],
    [
      "has limits and the machine cannot be read",
      WATCHING,
      "silent",
      "places: 2 of 5 open. Held at 2 because the load and the free memory of the machine could not be read. The system said nothing.",
    ],
  ] as const)(
    "comes second in a status and last in a summary when the policy %s",
    async (_when, policy, turn, line) => {
      const machineGauge = new TurningMachineGauge();
      machineGauge.turns[turn]();
      const app = testApplication({ policy, machineGauge });
      await plan(app, stream, oneStep);

      const listed = await overview(app);
      expect(listed).toHaveLength(1);
      expect(await status(app, TEST_PROJECT)).toEqual([
        "1 under way, 0 merged in the last 24 hours",
        line,
        ...listed,
      ]);

      const found = await summaryOver(app, TEST_PROJECT, 1);
      expect(await summaryLinesWithPlaces(app, found)).toEqual([...summaryLines(found), line]);
    },
  );
});
