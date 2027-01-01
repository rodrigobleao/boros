import * as fc from "fast-check";
import { expect, it } from "vitest";
import { isEventOfRemoteChecks } from "../state/events-beside-work.ts";
import { plan, policyWithLadderSoonAtItsEnd } from "./arbitraries.ts";
import { awaitingBothRounds } from "./both-rounds.ts";
import { walk, walkFrom } from "./walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 1_500, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const drawn = await fc.sample(fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices), SAME_WALKS_EVERY_TIME);
const bothRounds = awaitingBothRounds();
const said = drawn
  .flatMap(([steps, limits, picks]) => [
    ...walk(steps, limits, picks, true),
    ...walkFrom(bothRounds, steps, limits, picks, true),
  ])
  .flatMap(({ events }) => events.filter(isEventOfRemoteChecks))
  .map(({ type, purpose }) => `${type} ${purpose}`);

it("has walks that say that the checks at the remote were sent, told stuck and went on, for each purpose", () => {
  expect([...new Set(said)].sort()).toEqual([
    "ChecksSent change",
    "ChecksSent integration",
    "ChecksSent step",
    "ChecksToldStuck change",
    "ChecksToldStuck integration",
    "ChecksToldStuck step",
    "StuckChecksWentOn change",
    "StuckChecksWentOn integration",
    "StuckChecksWentOn step",
  ]);
});
