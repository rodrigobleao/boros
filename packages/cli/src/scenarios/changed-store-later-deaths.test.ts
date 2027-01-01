import { it, vi } from "vitest";
import {
  CALLS_OF_FIRST_HALF,
  CALLS_OF_GOING_BACK,
  type DeathOfService,
  deathsBeforeCalls,
  expectPreviousVersionAtWorkAfter,
} from "../testing/changed-store-deaths.ts";

vi.setConfig({ testTimeout: 120_000, maxConcurrency: 4 });

it.concurrent.each<DeathOfService>([
  ...deathsBeforeCalls(CALLS_OF_FIRST_HALF + 1, CALLS_OF_GOING_BACK),
  [`after any ${CALLS_OF_GOING_BACK}`, "SIGKILL", 0],
  [`before any ${CALLS_OF_GOING_BACK + 1}`, 4, 1],
])(
  "the service, killed %s of the disk as it goes back with the store, ends with the previous version at work",
  expectPreviousVersionAtWorkAfter,
);
