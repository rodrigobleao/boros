import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { STRICT_RULES } from "./concurrency";
import { heldFiles, queuePicture, queuePictureLines } from "./queue-holders";
import { type BatchPlan, holder, planBatch, type SchedulingInput } from "./select";

const card = (id: string, writeScope: string[], extra: Partial<Card> = {}): Card => ({
  id,
  title: `Card ${id}`,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  references: [],
  writeScope,
  tokenBudget: 1000,
  acceptance: ["works"],
  createdAt: "2026-12-01T00:00:00Z",
  ...extra,
});

const scope = (glob: string) => ({ repo: "web", glob });

function input(
  cards: Card[],
  leased: SchedulingInput["leased"],
  waited?: Map<string, number>,
): SchedulingInput {
  return { cards, frozenContracts: new Set(), leased, rules: STRICT_RULES, ...(waited ? { waited } : {}) };
}

const emptyPlan = (blockedBy: Map<string, string[]>): BatchPlan => ({
  picked: [],
  waiting: new Map([...blockedBy.keys()].map((id) => [id, "waits"])),
  blockedBy,
  reserved: new Map(),
  reserving: new Set(),
  broken: [],
  budgetHeld: new Map(),
  budgetRan: [],
});

describe("files holding the queue", () => {
  it("lists each shared file with the cards waiting on it and the running card holding it", () => {
    const running = card("APP-1", ["src/hot/**"], { status: "in_progress" });
    const cards = [
      running,
      card("APP-2", ["src/hot/**"]),
      card("APP-3", ["src/hot/**", "src/x/**"]),
      card("APP-4", ["src/cold/**"]),
    ];
    const i = input(cards, [holder("APP-1", [scope("src/hot/**")], running)]);
    const plan = planBatch(i, 4);
    expect(plan.picked.map((c) => c.id)).toEqual(["APP-4"]);
    expect(heldFiles(plan, i)).toEqual([
      { glob: "src/hot/**", holders: ["APP-1"], waiting: ["APP-2", "APP-3"] },
    ]);
  });

  it("names the aged card a reservation holds files for", () => {
    const running = card("APP-1", ["src/a/**"], { status: "in_progress" });
    const aged = card("APP-2", ["src/a/**", "src/b/**"]);
    const later = card("APP-3", ["src/b/**"], { createdAt: "2026-12-02T00:00:00Z" });
    const i = input(
      [running, aged, later],
      [holder("APP-1", [scope("src/a/**")], running)],
      new Map([["APP-2", 5]]),
    );
    const files = heldFiles(planBatch(i, 4), i);
    expect(files).toContainEqual({ glob: "src/a/**", holders: ["APP-1"], waiting: ["APP-2"] });
    expect(files).toContainEqual({ glob: "src/b/**", holders: ["APP-2"], waiting: ["APP-3"] });
  });

  it("takes the holders from the plan's decision, never from the overlap rules again", () => {
    const one = card("APP-1", ["src/hot/**"], { status: "in_progress" });
    const nine = card("APP-9", ["src/hot/**"], { status: "in_progress" });
    const waiting = card("APP-2", ["src/hot/**"]);
    const i = input(
      [one, nine, waiting],
      [holder("APP-1", [scope("src/hot/**")], one), holder("APP-9", [scope("src/hot/**")], nine)],
    );
    // The overlap rules would name APP-1 first; the plan says APP-9 holds the card.
    expect(heldFiles(emptyPlan(new Map([["APP-2", ["APP-9"]]])), i)).toEqual([
      { glob: "src/hot/**", holders: ["APP-9"], waiting: ["APP-2"] },
    ]);
    // A card the plan does not hold is never listed, whatever its scope overlaps.
    expect(heldFiles(emptyPlan(new Map()), i)).toEqual([]);
  });

  it("puts the most waited-on files first and keeps only the top ones", () => {
    const running = [card("R-1", ["src/a/**"]), card("R-2", ["src/b/**"])];
    const cards = [
      ...running,
      card("APP-1", ["src/a/**"]),
      card("APP-2", ["src/b/**"]),
      card("APP-3", ["src/b/**"]),
    ];
    const i = input(
      cards,
      running.map((r) => holder(r.id, [scope(r.writeScope[0] as string)], r)),
    );
    const plan = planBatch(i, 4);
    const picture = queuePicture(plan, i, { used: 2, active: 3, maxAgents: 4 }, 1);
    expect(picture.files.map((f) => f.glob)).toEqual(["src/b/**"]);
    expect(picture.more).toBe(1);
    expect(queuePictureLines(picture)).toEqual([
      "- slots: 2 used by this project, 3 in all, of scheduler.maxAgents 4",
      "- files holding the queue (1 more):",
      "  - src/b/**: held by R-2; waiting: APP-2, APP-3",
    ]);
  });

  it("shows only the slots when nothing waits for a file", () => {
    const i = input([card("APP-1", ["src/a/**"])], []);
    expect(queuePictureLines(queuePicture(planBatch(i, 4), i, { used: 0, active: 0, maxAgents: 4 }))).toEqual(
      ["- slots: 0 used by this project, 0 in all, of scheduler.maxAgents 4"],
    );
  });

  it("shows how many features yielded to fixes and ran under the limit while the error budget burns (boros#1399)", () => {
    const i = input([card("APP-1", ["src/a/**"])], []);
    const budget = { yielded: 2, ran: 1, limit: 1, since: "2026-12-18T10:00:00.000Z" };
    const picture = queuePicture(planBatch(i, 4), i, { used: 0, active: 0, maxAgents: 4, budget });
    expect(queuePictureLines(picture)).toEqual([
      "- slots: 0 used by this project, 0 in all, of scheduler.maxAgents 4",
      "- error budget burned, features yield to fixes: 2 yielded to fixes, 1 ran under the limit of 1 (slo.burnFeatureSlots) since 2026-12-18T10:00:00.000Z",
    ]);
  });
});
