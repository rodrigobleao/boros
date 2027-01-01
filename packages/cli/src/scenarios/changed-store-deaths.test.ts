import { it, vi } from "vitest";
import {
  CALLS_OF_FIRST_HALF,
  deathsBeforeCalls,
  expectPreviousVersionAtWorkAfter,
} from "../testing/changed-store-deaths.ts";

vi.setConfig({ testTimeout: 120_000, maxConcurrency: 4 });

it.concurrent.each(deathsBeforeCalls(1, CALLS_OF_FIRST_HALF))(
  "the service, killed %s of the disk as it goes back with the store, ends with the previous version at work",
  expectPreviousVersionAtWorkAfter,
);
