import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, setup, stopHeart } from "../../test/heart-setup";
import { createApp } from "./app";

afterEach(stopHeart);

const TOKEN = "a".repeat(64);

/**
 * The app over a real heart whose cards are read under their issue references: web#12 (old id WEB-3, blocked),
 * api#12 (Ready, so a bare #12 is ambiguous) and web#7 (old id WEB-7, in the backlog).
 */
async function withIssueCards() {
  const env = setup({ respond: () => approve });
  const project = env.heart.projects.get("app");
  const make = (id: string, extra: Partial<Card>) =>
    env.backend.createCard(
      project,
      Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-11T00:00:00Z", ...extra }),
    );
  await make("web#12", { alias: "WEB-3", status: "blocked" });
  await make("api#12", { repo: "api", status: "ready" });
  await make("web#7", { alias: "WEB-7", status: "backlog", backlog: "near-term", description: "Idea." });
  const { app } = createApp({
    heart: env.heart,
    settings: env.settings,
    passkeys: { valid: () => true, elevated: () => false } as never,
    uiDist: join(env.root, "no-ui"),
    settingsRepo: env.paths.settingsRepo,
    cliToken: TOKEN,
  });
  const cli = async (path: string, body: unknown) => {
    const r = await app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { reply?: string; error?: string } };
  };
  const get = async (path: string) => {
    const r = await app.request(path);
    return { status: r.status, body: (await r.json()) as { card?: { id: string }; error?: string } };
  };
  const card = (id: string) => env.backend.cards.get(`app/${id}`);
  return { ...env, app, cli, get, card };
}

describe("card references in the CLI and server endpoints (boros#891)", () => {
  it("resolves #<number>, repo#<number> and an old id to the same card in the app's card endpoint", async () => {
    const t = await withIssueCards();
    const ids = [];
    for (const ref of ["#7", "web#7", "WEB-7"])
      ids.push((await t.get(`/api/cards/app/${encodeURIComponent(ref)}`)).body.card?.id);
    expect(ids).toEqual(["web#7", "web#7", "web#7"]);
  });

  it("retries from the CLI the card named by its old id", async () => {
    const t = await withIssueCards();
    const r = await t.cli("/api/cli/retry", { project: "app", card: "WEB-3" });
    expect(r.status).toBe(200);
    expect(t.card("web#12")?.status).toBe("ready");
    expect(t.card("api#12")?.status).toBe("ready");
  });

  it("removes from the CLI the model pin of the card named by #<number>", async () => {
    const t = await withIssueCards();
    const r = await t.cli("/api/cli/model", { project: "app", card: "#7", model: null });
    expect(r.body).toEqual({ reply: "web#7 has no model pin: the routing matrix decides." });
  });

  it("edits in the app the card named by repo#<number>", async () => {
    const t = await withIssueCards();
    const r = await t.app.request(`/api/cards/app/${encodeURIComponent("web#7")}/edit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Renamed idea" }),
    });
    expect(r.status).toBe(200);
    expect(t.card("web#7")?.title).toBe("Renamed idea");
  });

  it("edits in the app the card named by its old id", async () => {
    const t = await withIssueCards();
    const r = await t.app.request("/api/cards/app/WEB-7/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Renamed by alias" }),
    });
    expect(r.status).toBe(200);
    expect(t.card("web#7")?.title).toBe("Renamed by alias");
  });

  it("refuses a CLI bite of a bare #<number> two repositories have, with the reason", async () => {
    const t = await withIssueCards();
    const r = await t.cli("/api/cli/command", { project: "app", command: "bite", arg: "#12" });
    expect(r.body.reply).toContain("#12 is ambiguous: web#12 and api#12; name the repository (repo#12)");
  });

  it("rejects an ambiguous #<number> given to the CLI with the reason", async () => {
    const t = await withIssueCards();
    const r = await t.cli("/api/cli/retry", { project: "app", card: "#12" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("#12 is ambiguous");
    expect(t.card("web#12")?.status).toBe("blocked");
  });

  it("rejects an unknown card reference given to the CLI with the reason", async () => {
    const t = await withIssueCards();
    const r = await t.cli("/api/cli/model", { project: "app", card: "web#99", model: null });
    expect(r).toEqual({ status: 400, body: { error: "app has no card web#99" } });
  });

  it("rejects an ambiguous #<number> given to a server endpoint with the reason", async () => {
    const t = await withIssueCards();
    const r = await t.get(`/api/cards/app/${encodeURIComponent("#12")}`);
    expect(r.status).toBe(404);
    expect(r.body.error).toContain("#12 is ambiguous");
  });

  it("rejects an unknown card reference given to a server endpoint with the reason", async () => {
    const t = await withIssueCards();
    const r = await t.get("/api/cards/app/WEB-99");
    expect(r).toEqual({ status: 404, body: { error: "app has no card WEB-99" } });
  });
});
