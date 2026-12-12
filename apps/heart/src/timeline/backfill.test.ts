import { describe, expect, it } from "vitest";
import { backfillPhases, type PhaseDraft, type SessionSpan } from "./backfill";

const s = (id: string, kind: string, startedAt: string, endedAt: string | null): SessionSpan => ({
  id,
  kind,
  runtime: "claude",
  startedAt,
  endedAt,
});

describe("backfillPhases", () => {
  it("skips sessions a recorded working phase already covers", () => {
    const recorded: PhaseDraft[] = [
      {
        status: "in_progress",
        kind: "working",
        start: "2026-01-01T00:00:00.000Z",
        end: null,
        backfilled: false,
      },
    ];
    expect(backfillPhases([s("f1", "fang", "2026-01-01T00:01:00.000Z", null)], recorded)).toEqual([]);
  });

  it("turns an uncovered fang into a backfilled in_progress phase and a chew into review", () => {
    const out = backfillPhases(
      [
        s("f1", "fang", "2026-01-01T00:01:00.000Z", "2026-01-01T00:02:00.000Z"),
        s("c1", "chew", "2026-01-01T00:03:00.000Z", null),
      ],
      [],
    );
    expect(out.map((p) => [p.status, p.end, p.backfilled])).toEqual([
      ["in_progress", "2026-01-01T00:02:00.000Z", true],
      ["review", null, true],
    ]);
  });
});
