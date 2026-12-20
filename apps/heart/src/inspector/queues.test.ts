import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";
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

describe("inspect_scheduler on a Ready card a long-term backlog card holds (boros#1553, ADR 0109)", () => {
  afterEach(stopHeart);

  it("names the long-term card, its lane and the user's release beside the unmet dependency", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    const add = (id: string, extra: Partial<Card>) =>
      t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "ready",
          writeScope: [`src/${id}/**`],
          createdAt: "2026-12-01T00:00:00Z",
          ...extra,
        }),
      );
    await add("APP-1", { dependsOn: ["APP-2"] });
    await add("APP-2", { status: "backlog", backlog: "long-term" });
    await add("APP-3", { dependsOn: ["APP-4"] });
    await add("APP-4", { status: "blocked" });
    await t.heart.cards(project);

    const tool = t.heart.inspectorTools("app").find((x) => x.name === "inspect_scheduler");
    const out = String(await tool?.handler({}));
    const line = (id: string) =>
      out.split("\n").find((l) => l.includes(id) && l.includes("unmet dependency"));
    expect(line("APP-1")).toContain("unmet dependency: APP-2 (backlog)");
    expect(line("APP-1")).toContain("APP-1 waits for APP-2, a long-term backlog card");
    expect(line("APP-1")).toContain("Promote APP-2 with promote_card or move it to the near-term lane");
    expect(line("APP-3")).toContain("unmet dependency: APP-4 (blocked)");
    expect(line("APP-3")).not.toContain("long-term");
  });
});
