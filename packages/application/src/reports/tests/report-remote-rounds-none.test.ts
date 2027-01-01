import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import {
  awaited,
  gatesPassed,
  SEALED,
  SEALED_AT_ZERO,
  sent,
  streamOf,
} from "../../testing/remote-rounds-told.ts";
import { reportOf, WorkReportSchema } from "../report.ts";

describe("the rounds of remote checks, in a report with none", () => {
  const ofOlderLog = streamOf(
    "books",
    ...SEALED_AT_ZERO,
    [1_000, awaited("change")],
    [61_000, gatesPassed("change")],
    [62_000, { type: "ChangeAssessed", head: SEALED, tier: "T0", because: "T0.", files: 1, lines: 4 }],
    [70_000, { type: "StreamMerged", commit: SEALED }],
  );
  const written = (histories: readonly StoredEvent[][], since?: number) =>
    JSON.stringify(reportOf(histories, since === undefined ? undefined : InstantSchema.parse(since)));

  it("are not named at all for an older log, which still says the time to the trunk", () => {
    expect(written([ofOlderLog])).not.toContain("roundsOfRemoteChecks");
    expect(reportOf([ofOlderLog]).msToMerge).toBe(70_000);
  });

  it("are not named when no round was sent in the period, though one was before it", () => {
    const early = streamOf(
      "maps",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [2_000, sent("change", "round-1")],
    );
    expect(written([])).not.toContain("roundsOfRemoteChecks");
    expect(written([early])).toContain('"roundsOfRemoteChecks":{"sent":1,"medianMsToBeSent":1000}');
    expect(written([early], 1)).not.toContain("roundsOfRemoteChecks");
  });
});

describe("the shape of the rounds of remote checks, in the report", () => {
  const isTaken = (roundsOfRemoteChecks: object) =>
    WorkReportSchema.safeParse({ ...reportOf([]), roundsOfRemoteChecks }).success;

  it("takes a report that has none", () => {
    expect(WorkReportSchema.safeParse(reportOf([])).success).toBe(true);
  });

  it("takes a count with both medians, or with none", () => {
    expect(isTaken({ sent: 1, medianMsToBeSent: 0, medianMsAtForge: 0.5 })).toBe(true);
    expect(isTaken({ sent: 1 })).toBe(true);
  });

  it.each([
    { sent: 0 },
    { sent: 1.5 },
    {},
    { sent: 1, medianMsToBeSent: -1 },
    { sent: 1, medianMsAtForge: -1 },
  ])("refuses %j", (rounds) => {
    expect(isTaken(rounds)).toBe(false);
  });
});
