import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, setup, stopHeart } from "../../test/heart-setup";
import { lines, text } from "../scheduler/scope-refresh-testing";
import { SCOPE_REFRESH_ONCE } from "./lifecycle";

afterEach(stopHeart);

describe("write scopes follow the code on first boot (FIX-107)", () => {
  /** A heart whose project's main split src/big.ts and assembles brain/CHANGELOG.md, after the card was planned. */
  async function plannedBeforeASplit(status: "backlog" | "ready" | "in_progress") {
    const t = setup({ respond: () => "ok" });
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(t.code, path)), { recursive: true });
      writeFileSync(join(t.code, path), content);
    };
    write("src/big.ts", text(lines("alpha", 15), lines("beta", 15)));
    write("brain/CHANGELOG.md", "# Changelog\n");
    write("brain/changelog.d/A-0.md", "### Added\n- a\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "init");
    const project = t.heart.projects.get("app");
    if (!project) throw new Error("no project");
    const card = Card.parse({
      ...newCard("APP-1", { writeScope: ["src/big.ts", "brain/CHANGELOG.md", "src/new.ts"] }),
      project: "app",
      status,
      createdAt: "2026-01-01T00:00:00Z",
    });
    await t.backend.createCard(project, card);
    rmSync(join(t.code, "src/big.ts"));
    write("src/big/alpha.ts", text(lines("alpha", 15)));
    write("src/big/beta.ts", text(lines("beta", 15)));
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "split big.ts");
    return { ...t, project };
  }

  it("refreshes every planned card's write scope once, on its log and in the undo log", async () => {
    const t = await plannedBeforeASplit("ready");

    await t.heart.refreshScopesOnce();

    const [card] = await t.backend.listCards(t.project);
    // The split's folder, never the list of its successors (HEART-114): the card names none of them.
    expect(card?.writeScope).toEqual(["src/big/**", "src/new.ts"]);
    const log = t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("src/big.ts: moved by a merge to src/big/**");
    expect(log[0]).toContain("brain/CHANGELOG.md: dropped, a release assembles it from fragments");
    expect(t.heart.undoLog.list("app").map((e) => [e.card, e.action])).toEqual([["APP-1", "update_card"]]);
    expect(t.db.kvGet(`${SCOPE_REFRESH_ONCE}:app`)).not.toBeNull();
  });

  it("does not run again once it ran for a project", async () => {
    const t = await plannedBeforeASplit("backlog");
    t.db.kvSet(`${SCOPE_REFRESH_ONCE}:app`, "2026-12-01T00:00:00Z");

    await t.heart.refreshScopesOnce();

    const [card] = await t.backend.listCards(t.project);
    expect(card?.writeScope).toEqual(["src/big.ts", "brain/CHANGELOG.md", "src/new.ts"]);
  });

  it("leaves a card someone works on as it is", async () => {
    const t = await plannedBeforeASplit("in_progress");

    await t.heart.refreshScopesOnce();

    const [card] = await t.backend.listCards(t.project);
    expect(card?.writeScope).toEqual(["src/big.ts", "brain/CHANGELOG.md", "src/new.ts"]);
    expect(t.heart.undoLog.list("app")).toEqual([]);
  });
});

describe("the restart notification (FIX-80)", () => {
  it("says a restarted card continues on its branch if it has one, pushed or not", async () => {
    const t = setup({ respond: () => "ok" });
    const project = t.heart.projects.get("app");
    if (!project) throw new Error("no project");
    const card = Card.parse({
      ...newCard("APP-1"),
      project: "app",
      status: "in_progress",
      createdAt: "2026-01-01T00:00:00Z",
    });
    await t.backend.createCard(project, card);

    await t.heart.recover();

    const notice = t.heart.notifier.list().find((n) => n.event === "card.handoff");
    expect(notice?.body).toContain(
      "continues on its branch if it has one, otherwise starts from the default branch",
    );
    // It is resuming, never put back in Ready (HEART-22).
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("in_progress");
    expect(notice?.title).toBe("APP-1 is resuming");
  });
});

describe("the heart narrates its event log (boros#314)", () => {
  it("narrates an event the heart records", async () => {
    const t = setup({ respond: () => "ok" });
    t.heart.d.db.kvSet("narrator.language", "en");
    t.heart.events.append({
      kind: "card.merged",
      project: "app",
      card: "app#9",
      actor: "heart",
      data: { pr: 12 },
    });
    await t.heart.eventConsumers.idle();
    expect(t.heart.narrator.list("app")[0]).toMatchObject({
      kind: "card.merged",
      language: "en",
      source: "template",
      what: "card app#9 was merged with pull request #12.",
    });
  });
});

describe("the narration language of the heart (boros#314)", () => {
  it("writes in the language kv holds, through the heart's writing role", async () => {
    const asked: string[] = [];
    const t = setup({ respond: () => "ok" });
    t.heart.d.db.kvSet("narrator.language", "pt-BR");
    // The heart's own writer is a session of the cheap role; here a stand-in answers for it.
    (t.heart.narrator as unknown as { d: { write: unknown } }).d.write = async (input: {
      language: string;
    }) => {
      asked.push(input.language);
      return { what: "um cartão foi integrado", why: "as checagens passaram", did: "boros segue" };
    };
    t.heart.events.append({
      kind: "card.merged",
      project: "app",
      card: "app#9",
      actor: "heart",
      data: { pr: 3 },
    });
    await t.heart.eventConsumers.idle();
    expect(asked).toEqual(["pt-BR"]);
    expect(t.heart.narrator.list("app")[0]).toMatchObject({ language: "pt-BR", source: "role" });
  });
});
