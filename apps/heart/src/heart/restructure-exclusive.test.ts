import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { movedOrDeleted, readRestructures } from "../pipeline/runner/scope";
import { planBatch } from "../scheduler/select";

afterEach(stopHeart);

const SPLIT_WHY =
  "it must not share src/ops.ts with APP-1: APP-1 moves, splits or deletes src/ops.ts, so it holds that file alone until it merges";

/**
 * APP-1 splits src/ops.ts (its title says so); APP-2 and APP-3 add to it. Under the default
 * scheduler.sharedFileConcurrency (2), two cards could write src/ops.ts at once.
 */
async function board(status: { split: Card["status"] }) {
  const t = setup({ respond: () => report("done", { lessons: [] }) });
  const project = t.heart.projects.get("app");
  const card = (id: string, title: string, writeScope: string[], s: Card["status"] = "ready") =>
    Card.parse({
      ...newCard(id, { title, writeScope }),
      project: "app",
      status: s,
      createdAt: "2026-12-12T00:00:00Z",
    });
  const split = card(
    "APP-1",
    "Split src/ops.ts into one file per topic",
    ["src/ops.ts", "src/ops/**"],
    status.split,
  );
  const adds = [
    card("APP-2", "Add a retry section to the operations", ["src/ops.ts", "lib/retry/**"]),
    card("APP-3", "Add a quota section to the operations", ["src/ops.ts", "lib/quota/**"]),
  ];
  for (const c of [split, ...adds]) await t.backend.createCard(project, c);
  if (status.split === "in_progress")
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      "app",
      "APP-1",
      JSON.stringify([
        { repo: "web", glob: "src/ops.ts" },
        { repo: "web", glob: "src/ops/**" },
      ]),
      "2026-12-12T00:00:00Z",
    );
  const plan = async () => {
    const cards = await t.heart.cards(project);
    return planBatch(t.heart.schedulingInput(cards), 4);
  };
  return { ...t, project, plan };
}

describe("a card that moves, splits or deletes a file others write takes it alone (HEART-169)", () => {
  it("makes the other Ready cards wait for a running card that splits their file, with that reason", async () => {
    const t = await board({ split: "in_progress" });
    const p = await t.plan();
    expect(p.picked.map((c) => c.id)).toEqual([]);
    expect(p.waiting.get("APP-2")).toBe(SPLIT_WHY);
    expect(p.waiting.get("APP-3")).toBe(SPLIT_WHY);
    // The queue picture names the file and the card holding it.
    const picture = t.heart.queuePicture("app", await t.heart.cards(t.project));
    expect(picture.files).toEqual([{ glob: "src/ops.ts", holders: ["APP-1"], waiting: ["APP-2", "APP-3"] }]);
  });

  it("starts the splitting card alone on the file when it is Ready next to cards that write it", async () => {
    const t = await board({ split: "ready" });
    const p = await t.plan();
    expect(p.picked.map((c) => c.id)).toEqual(["APP-1"]);
    expect(p.waiting.get("APP-2")).toBe(SPLIT_WHY);
    expect(p.waiting.get("APP-3")).toBe(SPLIT_WHY);
  });

  it("holds a file the card's branch was seen to move or delete, though its text says nothing", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    mkdirSync(join(t.code, "src"), { recursive: true });
    writeFileSync(join(t.code, "src/ops.ts"), "export const a = 1;\n");
    writeFileSync(join(t.code, "src/old.ts"), "export const b = 2;\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "ops");
    const base = git(t.code, "rev-parse", "HEAD").trim();
    git(t.code, "checkout", "-qb", "feat/APP-1");
    git(t.code, "mv", "src/ops.ts", "src/operations.ts");
    rmSync(join(t.code, "src/old.ts"));
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "tidy");
    const quiet = Card.parse({
      ...newCard("APP-1", { title: "Tidy the source", writeScope: ["src/**"] }),
      project: "app",
      status: "in_progress",
      createdAt: "2026-12-12T00:00:00Z",
    });
    const writer = Card.parse({
      ...newCard("APP-2", { title: "Add a retry section", writeScope: ["src/ops.ts", "lib/**"] }),
      project: "app",
      status: "ready",
      createdAt: "2026-12-12T00:00:00Z",
    });
    for (const c of [quiet, writer]) await t.backend.createCard(project, c);
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      "app",
      "APP-1",
      JSON.stringify([{ repo: "web", glob: "src/**" }]),
      "2026-12-12T00:00:00Z",
    );
    const cards = await t.heart.cards(project);
    // Shared under the limit while nothing says APP-1 restructures src/ops.ts.
    expect(planBatch(t.heart.schedulingInput(cards), 4).picked.map((c) => c.id)).toEqual(["APP-2"]);

    expect(await t.heart.runner.observeRestructures(project, quiet, t.code, base)).toEqual([
      "src/old.ts",
      "src/ops.ts",
    ]);
    expect(readRestructures(t.db, "app")).toEqual(new Map([["APP-1", ["src/old.ts", "src/ops.ts"]]]));
    const p = planBatch(t.heart.schedulingInput(cards), 4);
    expect(p.picked).toEqual([]);
    expect(p.waiting.get("APP-2")).toBe(
      "it must not share src/ops.ts with APP-1: APP-1 moves, splits or deletes src/ops.ts, so it holds that file alone until it merges",
    );
  });

  it("reads the renamed and deleted paths of git diff --name-status", () => {
    expect(movedOrDeleted("M\tsrc/a.ts\nR087\tsrc/b.ts\tsrc/b/one.ts\nD\tsrc/c.ts\nA\tsrc/d.ts")).toEqual([
      "src/b.ts",
      "src/c.ts",
    ]);
  });
});
