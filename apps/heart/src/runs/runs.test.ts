import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DigestItem, RunSummary, UnseenRun } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Db } from "../db/database";
import type { Heart } from "../heart";
import { createApp } from "../server/app";
import { digestItem, END, eatFacts, LICK_CARDS, lickFacts, START } from "./fixtures";
import { RunLog } from "./runs";
import type { RunFacts } from "./summary";

/** A run log over an in-memory database, the API in front of it, and a clock and facts the test sets. */
function setup() {
  let now = new Date(START);
  let facts: RunFacts = eatFacts();
  let items: DigestItem[] = [];
  let failing = false;
  const windows: Array<{ since: string; until: string }> = [];
  const runs = new RunLog({
    db: new Db(":memory:"),
    facts: async (_project, window) => {
      windows.push(window);
      if (failing) throw new Error("cards unreadable");
      return facts;
    },
    items: async () => items,
    now: () => now,
  });
  const { app } = createApp({
    heart: { runs } as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  return {
    runs,
    app,
    windows,
    at: (iso: string) => {
      now = new Date(iso);
    },
    facts: (f: RunFacts) => {
      facts = f;
    },
    items: (i: DigestItem[]) => {
      items = i;
    },
    fail: (on: boolean) => {
      failing = on;
    },
  };
}

const summaryOf = async (r: Response) => RunSummary.parse(await r.json());

describe("the run log", () => {
  it("continues the open run of a kind instead of opening another", () => {
    const t = setup();
    const id = t.runs.start("app", "eat");
    expect(t.runs.start("app", "eat")).toBe(id);
    expect(t.runs.start("app", "lick_all")).not.toBe(id);
    expect(t.runs.start("web", "eat")).not.toBe(id);
  });

  it("builds the summary over the run's window when it ends", async () => {
    const t = setup();
    t.runs.start("app", "eat");
    t.at(END);
    const s = await t.runs.end("app", "eat");
    expect(t.windows).toEqual([{ since: START, until: END }]);
    expect(s?.merged.map((m) => m.card)).toEqual(["APP-1"]);
  });

  it("ends a run once", async () => {
    const t = setup();
    t.runs.start("app", "eat");
    const [a, b] = await Promise.all([t.runs.end("app", "eat"), t.runs.end("app", "eat")]);
    expect([a === null, b === null].sort()).toEqual([false, true]);
  });

  it("keeps a run open when its summary cannot be built", async () => {
    const t = setup();
    const id = t.runs.start("app", "eat");
    t.fail(true);
    await expect(t.runs.end("app", "eat")).rejects.toThrow(/cards unreadable/);
    expect(t.runs.start("app", "eat")).toBe(id);
    t.fail(false);
    expect((await t.runs.end("app", "eat"))?.id).toBe(id);
  });

  it("records a lick all's queued cards and failures for its outcomes", async () => {
    const t = setup();
    t.facts(lickFacts());
    t.runs.start("app", "lick_all", LICK_CARDS);
    t.runs.fail("app", "lick_all", "APP-13", "first");
    t.runs.fail("app", "lick_all", "APP-13", "promote_card failed 3 times");
    const s = await t.runs.end("app", "lick_all");
    expect(s?.failures.map((f) => f.why)).toEqual(["promote_card failed 3 times"]);
    expect(s?.interviewed.find((i) => i.card === "APP-13")?.outcome).toBe("gave_up");
  });
});

describe("the run summary API", () => {
  it("serves an eat's summary with the digest items still open", async () => {
    const t = setup();
    const id = t.runs.start("app", "eat");
    t.at(END);
    await t.runs.end("app", "eat");
    t.items([digestItem(7, "decision", "D-1"), digestItem(8, "failure", "APP-2")]);
    const r = await t.app.request(`/api/projects/app/runs/${id}/summary`);
    expect(r.status).toBe(200);
    const s = await summaryOf(r);
    expect(s.kind).toBe("eat");
    expect(s.blocked).toEqual([
      expect.objectContaining({
        card: "APP-2",
        cause: "tests fail on CI",
        item: expect.objectContaining({ id: 8 }),
      }),
    ]);
    expect(s.created.map((c) => c.card)).toEqual(["APP-7", "FIX-1"]);
    expect(s.decisions.map((d) => [d.id, d.item?.id])).toEqual([["D-1", 7]]);
    expect(s.needsYou.map((n) => [n.card, n.item])).toEqual([["APP-3", null]]);
    expect(s.tokens.total).toBe(21_800);
    expect(s.next.length).toBeGreaterThan(0);
  });

  it("serves a lick all's summary", async () => {
    const t = setup();
    t.facts(lickFacts());
    const id = t.runs.start("app", "lick_all", LICK_CARDS);
    t.runs.fail("app", "lick_all", "APP-13", "promote_card failed 3 times");
    t.at(END);
    await t.runs.end("app", "lick_all");
    const s = await summaryOf(await t.app.request(`/api/projects/app/runs/${id}/summary`));
    expect(s.kind).toBe("lick_all");
    expect(s.interviewed.map((i) => i.outcome)).toEqual([
      "promoted",
      "cancelled",
      "backlog",
      "gave_up",
      "other",
    ]);
    expect(s.created.map((c) => c.card)).toEqual(["APP-15"]);
    expect(s.decisions.map((d) => d.id)).toEqual(["D-6"]);
    expect(s.failures.map((f) => f.card)).toEqual(["APP-13"]);
    expect(s.ready.map((c) => c.card)).toEqual(["APP-10", "APP-15"]);
  });

  it("answers 404 for a run still open, of another project or unknown, and 400 for a bad id", async () => {
    const t = setup();
    const id = t.runs.start("app", "eat");
    expect((await t.app.request(`/api/projects/app/runs/${id}/summary`)).status).toBe(404);
    await t.runs.end("app", "eat");
    expect((await t.app.request(`/api/projects/web/runs/${id}/summary`)).status).toBe(404);
    expect((await t.app.request("/api/projects/app/runs/99/summary")).status).toBe(404);
    expect((await t.app.request("/api/projects/app/runs/abc/summary")).status).toBe(400);
  });

  it("lists ended runs until the user has seen them", async () => {
    const t = setup();
    const id = t.runs.start("app", "eat");
    t.runs.start("app", "lick_all");
    await t.runs.end("app", "eat");
    const unseen = z.array(UnseenRun).parse(await (await t.app.request("/api/runs/unseen")).json());
    expect(unseen.map((u) => [u.project, u.id, u.kind])).toEqual([["app", id, "eat"]]);
    expect((await t.app.request(`/api/projects/app/runs/${id}/seen`, { method: "POST" })).status).toBe(200);
    expect(await (await t.app.request("/api/runs/unseen")).json()).toEqual([]);
    expect((await summaryOf(await t.app.request(`/api/projects/app/runs/${id}/summary`))).seen).toBe(true);
    expect((await t.app.request("/api/projects/app/runs/99/seen", { method: "POST" })).status).toBe(404);
  });
});
