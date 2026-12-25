import { describe, expect, it } from "vitest";
import { planned, SEALED } from "../testing/telling.ts";
import { instantAt, usageAt } from "../testing/walk.ts";
import { evolve } from "./evolve.ts";

const usage = usageAt(1);
const sonnet = { runtime: "claude", model: "sonnet" };

describe("the log of a second reading", () => {
  const asked = { type: "SecondReadingAsked", head: SEALED, tier: "T3", route: sonnet } as const;
  const postponed = {
    type: "SecondReadingPostponed",
    runtime: "claude",
    until: instantAt(60),
    why: "",
    usage,
  } as const;
  const recorded = { type: "SecondReadingRecorded", verdict: { kind: "no_defect_found" }, usage } as const;

  const reported = { type: "DefectsReported", report: { kind: "nowhere" } } as const;

  it.each([asked, postponed, recorded, reported])(
    "holds no $type of a stream that has work ahead of it",
    (event) => {
      expect(evolve(planned(), event)).toEqual({
        status: "inconsistent",
        event: event.type,
        previous: "ready",
      });
    },
  );

  it.each([asked, postponed, recorded, reported])(
    "holds no $type of a merged stream that asked no reading",
    (event) => {
      expect(
        evolve({ status: "merged", commit: SEALED, trunk: { kind: "asked", reading: 1 } }, event),
      ).toEqual({
        status: "inconsistent",
        event: event.type,
        previous: "merged",
      });
    },
  );
});
