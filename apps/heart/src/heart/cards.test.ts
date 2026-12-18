import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("board listings in the event log (boros#1374)", () => {
  it("records each listing of a project's cards as a board.listed event", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    await t.heart.cards(project);
    await t.heart.cards(project);
    const rows = t.db.all<{ project: string; card: string | null; data: string }>(
      "SELECT project, card, data FROM events WHERE kind = 'board.listed' ORDER BY seq",
    );
    expect(rows).toEqual([
      { project: "", card: null, data: JSON.stringify({ project: "app" }) },
      { project: "", card: null, data: JSON.stringify({ project: "app" }) },
    ]);
  });
});
