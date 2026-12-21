import type { SessionKind } from "@boros/shared";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import { FINISHED_CARD_SINCE } from "./finished-card-sessions";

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

  it("keeps the live sessions of a card that was cancelled and then reopened, when its old event is delivered late", async () => {
    const w = await world();
    const card = (await w.t.heart.cards(w.project))[0] as Card;
    w.t.heart.eventConsumers.stop();
    await w.t.heart.setCardStatus(w.project, card, "cancelled");
    await w.t.heart.setCardStatus(w.project, card, "in_progress");
    w.start("fang");
    // A heart that boots after the changes reads them from the stored cursor.
    const next = new Heart({ ...w.t.heart.d });
    replaceHeart(next);
    await next.eventConsumers.idle();
    expect(w.open()).toEqual(["fang"]);
  });

  it("ends the sessions of a card that finished while the heart was down, once the heart is back", async () => {
    const w = await world();
    const card = (await w.t.heart.cards(w.project))[0] as Card;
    w.start("fang");
    w.t.heart.eventConsumers.stop();
    await w.t.heart.setCardStatus(w.project, card, "done", { merged: false });
    expect(w.open()).toEqual(["fang"]);
    const next = new Heart({ ...w.t.heart.d });
    replaceHeart(next);
    await next.eventConsumers.idle();
    expect(w.open()).toEqual([]);
  });

  it("ignores a card finished before the consumer began", async () => {
    const w = await world();
    const card = (await w.t.heart.cards(w.project))[0] as Card;
    w.t.heart.eventConsumers.stop();
    await w.t.heart.setCardStatus(w.project, card, "done", { merged: false });
    w.t.db.kvSet(FINISHED_CARD_SINCE, "2999-01-01T00:00:00.000Z");
    w.start("fang");
    const next = new Heart({ ...w.t.heart.d });
    replaceHeart(next);
    await next.eventConsumers.idle();
    expect(w.open()).toEqual(["fang"]);
  });
});

describe("the paths that finish a card end its sessions", () => {
  const open = (t: ReturnType<typeof setup>, card: string) =>
    t.heart.sessions.list("app").filter((s) => s.cardId === card && s.state !== "ended");
  const stray = (t: ReturnType<typeof setup>, card: string) =>
    t.heart.sessions.start({
      project: "app",
      kind: "judge",
      role: "fang",
      risk: "low",
      title: "left over",
      cardId: card,
      cwd: t.heart.d.paths.home,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });

  it("ends them when a card is already satisfied", async () => {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner") return "ok";
        if (opts.level === "investigator") {
          if (!opts.instructions.includes("You are the boros review verifier")) return approve;
          return `\`\`\`boros-verification\n${JSON.stringify({ findings: [{ finding: 1, confirmed: true, why: "there" }] })}\n\`\`\``;
        }
        return report("done", { alreadyDone: [{ criterion: 1, evidence: "README.md:1 holds it" }] });
      },
    });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    stray(t, "APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    await t.heart.eventConsumers.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(open(t, "APP-1")).toEqual([]);
  });

  it("ends them when a rescue round merges the card", async () => {
    let reviews = 0;
    const changes = `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings: [{ severity: "blocking", file: "src/a.ts", summary: "p", evidence: "src/a.ts:1 shows p" }] })}\n\`\`\``;
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          if (text.startsWith("Verify the findings")) return "ok";
          return opts.instructions.includes("(rescue)") || ++reviews > 2 ? approve : changes;
        }
        return report("done");
      },
      writes: (opts) => ({ "src/a.ts": `${opts.instructions.includes("(rescue)") ? "rescued" : "a"}\n` }),
    });
    t.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-model" }] } });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    stray(t, "APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    await t.heart.eventConsumers.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(open(t, "APP-1")).toEqual([]);
  });

  it("ends them when a rescue session ships its card", async () => {
    const t = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : "Fixed."),
      writes: { "src/fix.ts": "export const fixed = true;\n" },
    });
    const r = await t.heart.startRescue("app", "fix it");
    await until(() => t.heart.sessions.get(r.sessionId)?.state === "waiting_user");
    stray(t, "RESCUE-1");
    expect(await t.heart.shipRescue("app")).toBe("merged");
    await t.heart.eventConsumers.idle();
    expect(open(t, "RESCUE-1")).toEqual([]);
  });

  it("ends them when an adoption merges its card", async () => {
    let headAction: unknown = null;
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        return approve;
      },
    });
    const head = t.heart.head("app");
    headAction = { action: "adopt_items", items: ["testing@1.0.0"] };
    await t.heart.chat(head.id, "adopt it");
    headAction = null;
    const pending = t.heart.listPendingActions().at(-1);
    if (!pending) throw new Error("no pending action");
    stray(t, "ADOPT-1");
    await t.heart.approveAction(pending.id);
    await t.heart.idle();
    await t.heart.eventConsumers.idle();
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("done");
    expect(open(t, "ADOPT-1")).toEqual([]);
  });
});

describe("the sweep on the heart's interval (sweep #158)", () => {
  it("reports a sweep that throws as a problem and still wakes the tick", async () => {
    const w = await world();
    const order: string[] = [];
    const failure = new Error("the sessions table is locked");
    const problem = vi.spyOn(w.t.heart, "problem").mockImplementation(() => {
      order.push("problem");
    });
    vi.spyOn(w.t.heart, "wake").mockImplementation(() => {
      order.push("wake");
    });
    w.t.heart.start(20);
    await w.t.heart.recovering;
    // Every sweep throws from now on (the boot chain's own may still come): the interval's goes on to the tick.
    vi.spyOn(w.t.heart, "endFinishedCardSessions").mockImplementation(() => {
      order.push("sweep");
      throw failure;
    });
    await until(() => order.includes("wake"));
    expect(problem).toHaveBeenCalledWith(failure);
    expect(order.join(",")).toContain("sweep,problem,wake");
  });
});
