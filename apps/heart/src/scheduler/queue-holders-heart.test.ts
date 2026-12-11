import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

/** A running card writing src/hot/**, two Ready cards waiting on it and one free card. */
async function queued() {
  const t = setup({ respond: () => report("done", { lessons: [] }) });
  t.settings.update({ scheduler: { maxAgents: 3, sharedFileConcurrency: 1 } });
  const project = t.heart.projects.get("app");
  const cards = [
    { id: "APP-1", status: "in_progress", writeScope: ["src/hot/**"] },
    { id: "APP-2", status: "ready", writeScope: ["src/hot/**"] },
    { id: "APP-3", status: "ready", writeScope: ["src/hot/**", "src/x/**"] },
    { id: "APP-4", status: "ready", writeScope: ["src/cold/**"] },
  ];
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard(c.id), ...c, project: "app", createdAt: `2026-12-0${i + 1}T00:00:00Z` }),
    );
  t.heart.running.set("app/APP-1", Promise.resolve());
  t.db.run(
    "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', ?, '2026-12-08T10:00:00Z')",
    JSON.stringify([{ repo: "web", glob: "src/hot/**" }]),
  );
  return t;
}

const SLOTS = "- slots: 1 used by this project, 1 in all, of scheduler.maxAgents 3";
const HELD = "  - src/hot/**: held by APP-1; waiting: APP-2, APP-3";

describe("the queue picture in the status file, boros status and inspect_scheduler (HEART-161)", () => {
  it("shows boros status the slots used against maxAgents and the files holding the queue", async () => {
    const t = await queued();
    const out = await t.heart.command("app", "rattle");
    expect(out).toContain(SLOTS);
    expect(out).toContain(`- files holding the queue:\n${HELD}`);
  });

  it("writes them into the project's status file", async () => {
    const t = await queued();
    await t.heart.refreshStatus("app");
    const file = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(file).toContain(`## Queue\n${SLOTS}\n- files holding the queue:\n${HELD}`);
  });

  it("shows them in inspect_scheduler for each project", async () => {
    const t = await queued();
    await t.heart.cards(t.heart.projects.get("app"));
    const tool = t.heart.inspectorTools("app").find((x) => x.name === "inspect_scheduler");
    const out = (await tool?.handler({})) ?? "";
    expect(out).toContain(`Project app: 3 Ready card(s), in pick order.\n${SLOTS}`);
    expect(out).toContain(HELD);
  });
});
