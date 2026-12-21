import type { SessionKind } from "@boros/shared";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

async function world(status: Card["status"] = "in_progress") {
  const t = setup({ respond: () => report("done") });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-11T00:00:00Z", status }),
  );
  await t.heart.cards(project);
  await t.heart.eventConsumers.idle();
  const start = (kind: SessionKind, card: string | null = "APP-1") =>
    t.heart.sessions.start({
      project: "app",
      kind,
      role: "fang",
      risk: "low",
      title: `${kind} session`,
      cardId: card,
      cwd: t.heart.d.paths.home,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
  const open = (card = "APP-1") =>
    t.heart.sessions
      .list("app")
      .filter((s) => s.cardId === card && s.state !== "ended")
      .map((s) => s.kind)
      .sort();
  return { t, project, start, open };
}

describe("sessions of a finished card", () => {
  it("ends every session of a card that becomes done, whatever path moved it", async () => {
    const w = await world();
    w.start("fang");
    w.start("rescue");
    w.start("chew");
    const other = w.start("fang", "APP-2");
    expect(w.open()).toEqual(["chew", "fang", "rescue"]);
    await w.t.heart.setCardStatus(w.project, (await w.t.heart.cards(w.project))[0] as Card, "done", {
      merged: false,
    });
    await until(() => w.open().length === 0);
    expect(w.t.heart.sessions.get(other.id)?.state).not.toBe("ended");
  });

  it("ends every session of a card that is cancelled", async () => {
    const w = await world();
    w.start("fang");
    w.start("judge");
    await w.t.heart.setCardStatus(w.project, (await w.t.heart.cards(w.project))[0] as Card, "cancelled");
    await until(() => w.open().length === 0);
  });

  it("ends the sessions of a card that GitHub moved to done, seen by a reconcile", async () => {
    const w = await world();
    w.start("fang");
    const card = (await w.t.heart.cards(w.project))[0] as Card;
    await w.t.backend.setStatus(w.project, card, "done");
    await w.t.heart.cards(w.project);
    await until(() => w.open().length === 0);
  });

  it("ends the open sessions of a card already done when the heart sweeps", async () => {
    const w = await world("done");
    w.start("fang");
    w.start("rescue");
    expect(w.open()).toEqual(["fang", "rescue"]);
    expect(w.t.heart.endFinishedCardSessions()).toBe(2);
    expect(w.open()).toEqual([]);
  });

  it("leaves the sessions of a card still in progress", async () => {
    const w = await world();
    w.start("fang");
    expect(w.t.heart.endFinishedCardSessions()).toBe(0);
    expect(w.open()).toEqual(["fang"]);
  });
});
