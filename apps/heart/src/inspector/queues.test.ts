import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { holdReportKey, idleMinutesKey } from "../scheduler/waits";
import { holdLines } from "./queues";

describe("inspect_scheduler's holds and idle minutes (boros#1424)", () => {
  it("shows each hold with its remedy and the day's idle minutes by hold cause", () => {
    const db = new Db(":memory:");
    db.kvSet(
      holdReportKey("app"),
      JSON.stringify({
        at: "2026-12-18T10:00:00.000Z",
        holds: [
          {
            kind: "circuit-breaker",
            reason: "circuit breaker: its circuit breaker is open until it is closed: 3 code failures",
            remedy: { by: "someone closing the breaker", at: "unknown", inFlight: false },
            cards: ["APP-1", "APP-2"],
          },
        ],
      }),
    );
    db.kvSet(
      idleMinutesKey("app"),
      JSON.stringify({ day: "2026-12-18", byCause: { "circuit breaker": 42 } }),
    );
    expect(holdLines({ db }, "app")).toEqual([
      "Holds as of 2026-12-18T10:00:00.000Z, each with its remedy:",
      "- circuit breaker (APP-1, APP-2): circuit breaker: its circuit breaker is open until it is closed: 3 code failures; ends with someone closing the breaker, at an unknown time; nothing is fixing it now, so it degrades to one slot",
      "Idle with Ready work on 2026-12-18, by hold cause: circuit breaker 42 min.",
    ]);
  });

  it("shows nothing for a project with no hold and no idle minute", () => {
    expect(holdLines({ db: new Db(":memory:") }, "app")).toEqual([]);
  });
});
