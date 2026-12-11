import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Card, type Decision, SettingsSchema, type UndoEntry } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { Db } from "../db/database";
import { DigestService, type DigestSources, digestText } from "./digest";

const defaults = SettingsSchema.parse(
  YAML.parse(readFileSync(join(import.meta.dirname, "../../../../brain/defaults.yaml"), "utf8")),
);

const decision = (id: string): Decision => ({
  id,
  project: "app",
  card: "APP-1",
  kind: "database",
  question: "Which database?",
  options: ["sqlite", "postgres"],
  choice: "sqlite",
  rationale: "small",
  sources: [],
  confidence: "medium",
  reversalCost: "low",
  door: "two-way",
  status: "provisional",
  origin: "judge",
  supersedes: null,
  supersededBy: null,
  swapCard: null,
  createdAt: "2026-12-03T00:00:00.000Z",
});

const action = (id: string, undoable = true): UndoEntry => ({
  id,
  project: "app",
  card: "APP-2",
  action: undoable ? "cancel_card" : "reply_fang",
  summary: "Cancel APP-2: duplicate",
  undoable,
  at: "2026-12-03T00:00:00.000Z",
  undoneAt: null,
  undoNote: null,
});

const blocked = { id: "APP-3", title: "Card APP-3", status: "blocked" } as Card;

/** A digest service over one project, with a clock the test moves and sources it changes. */
function setup(db = new Db(":memory:"), digestAt: string | null = null) {
  // 2026-12-03 is a Thursday: 07:00 is sleep, 08:30 is awake (brain/defaults.yaml).
  let now = new Date(2026, 11, 3, 7, 0);
  const sources: DigestSources = { decisions: [], actions: [], stuck: [], idle: [], quota: [] };
  const sent: Array<{ project: string; body: string; url: string }> = [];
  const digest = new DigestService({
    db,
    settings: () => ({ ...defaults.notifications, digestAt }),
    projects: () => ["app"],
    sources: async () => sources,
    send: (project, _title, body, url) => sent.push({ project, body, url }),
    now: () => now,
  });
  const at = (day: number, h: number, m = 0) => {
    now = new Date(2026, 11, day, h, m);
  };
  return { db, digest, sources, sent, at };
}

describe("the digest", () => {
  it("lists decisions, then actions, failures and merged cards, each verb where it applies", async () => {
    const t = setup();
    t.sources.stuck.push({ card: blocked, why: "CI failed" });
    t.sources.actions.push(action("U-1"), action("U-2", false));
    t.sources.decisions.push(decision("D-1"));
    t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
    t.digest.recordMerged("app", { id: "APP-5", title: "Card APP-5" });
    const view = await t.digest.view("app");
    expect(view.items.map((i) => [i.kind, i.ref, i.verbs])).toEqual([
      ["decision", "D-1", ["accept", "swap"]],
      ["action", "U-1", ["undo"]],
      ["action", "U-2", []],
      ["failure", "APP-3", []],
      ["merged", "APP-4", []],
      ["merged", "APP-5", []],
    ]);
    const text = digestText(view);
    expect(text.indexOf("Decisions to audit")).toBeLessThan(text.indexOf("Actions to undo"));
    expect(text.indexOf("Actions to undo")).toBeLessThan(text.indexOf("Failures"));
    expect(text).toContain("Merged (2): APP-4, APP-5");
  });

  it("keeps a note once per ref, after failures and before merged cards", async () => {
    const t = setup();
    t.sources.stuck.push({ card: blocked, why: "CI failed" });
    const note = {
      ref: "github-native-fields",
      title: "Cards moved to GitHub native fields",
      detail: "Moved 4 cards",
    };
    t.digest.recordNote("app", note);
    t.digest.recordNote("app", { ...note, detail: "again" });
    t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
    const view = await t.digest.view("app");
    expect(view.items.map((i) => [i.kind, i.ref, i.card, i.detail])).toEqual([
      ["failure", "APP-3", "APP-3", "CI failed"],
      ["note", "github-native-fields", null, "Moved 4 cards"],
      ["merged", "APP-4", "APP-4", ""],
    ]);
    const text = digestText(view);
    expect(text.indexOf("Failures")).toBeLessThan(text.indexOf("Notes:"));
    expect(text).toContain("Cards moved to GitHub native fields");
  });

  it("drops an item whose cause went away, and brings it back if the cause returns", async () => {
    const t = setup();
    t.sources.stuck.push({ card: blocked, why: "CI failed" });
    expect((await t.digest.view("app")).items).toHaveLength(1);
    t.sources.stuck.length = 0;
    expect((await t.digest.view("app")).items).toEqual([]);
    t.sources.stuck.push({ card: blocked, why: "CI failed again" });
    expect((await t.digest.view("app")).items[0]?.detail).toBe("CI failed again");
  });

  describe("routine expiry (HEART-80)", () => {
    /** A digest service whose routine items expire after `days`, with a fake clock starting 2026-12-03 07:00. */
    function setup(days = defaults.notifications.routineExpiryDays) {
      const db = new Db(":memory:");
      let now = new Date(2026, 11, 3, 7, 0);
      const sources: DigestSources = { decisions: [], actions: [], stuck: [], idle: [], quota: [] };
      const digest = new DigestService({
        db,
        settings: () => defaults.notifications,
        projects: () => ["app"],
        sources: async () => sources,
        send: () => {},
        now: () => now,
        routineExpiryDays: () => days,
      });
      const at = (day: number, h: number, m = 0) => {
        now = new Date(2026, 11, day, h, m);
      };
      return { db, digest, sources, at };
    }
    const expiredAt = (t: ReturnType<typeof setup>, ref: string) =>
      t.db.get<{ expired_at: string | null; acknowledged_at: string | null }>(
        "SELECT expired_at, acknowledged_at FROM digest_items WHERE ref = ?",
        ref,
      );

    it("defaults routineExpiryDays to 7 in brain/defaults.yaml", () => {
      expect(defaults.notifications.routineExpiryDays).toBe(7);
    });

    it("keeps merged, action and note items open one day before routineExpiryDays", async () => {
      const t = setup();
      t.sources.actions.push(action("U-1"));
      t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
      t.digest.recordNote("app", { ref: "n-1", title: "A note", detail: "" });
      await t.digest.sync("app");
      t.at(9, 7); // 6 days later
      expect((await t.digest.view("app")).items.map((i) => i.ref)).toEqual(["U-1", "n-1", "APP-4"]);
      expect(expiredAt(t, "U-1")?.expired_at).toBeNull();
    });

    it("keeps routine items open at exactly routineExpiryDays", async () => {
      const t = setup();
      t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
      t.at(10, 7); // exactly 7 days later
      expect((await t.digest.view("app")).items.map((i) => i.ref)).toEqual(["APP-4"]);
    });

    it("expires merged, action and note items one day after routineExpiryDays, recording when", async () => {
      const t = setup();
      t.sources.actions.push(action("U-1"));
      t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
      t.digest.recordNote("app", { ref: "n-1", title: "A note", detail: "" });
      await t.digest.sync("app");
      t.at(11, 7); // 8 days later
      await t.digest.sync("app");
      const at = new Date(2026, 11, 11, 7).toISOString();
      for (const ref of ["U-1", "APP-4", "n-1"])
        expect(expiredAt(t, ref)).toEqual({ expired_at: at, acknowledged_at: at });
      expect((await t.digest.view("app")).items).toEqual([]);
    });

    it("never expires failure, parked or decision items", async () => {
      const t = setup();
      t.sources.stuck.push(
        { card: blocked, why: "CI failed" },
        { card: { id: "APP-6", title: "Card APP-6", status: "needs_decision" } as Card, why: "asks" },
      );
      t.sources.decisions.push(decision("D-1"));
      await t.digest.sync("app");
      t.at(30, 7);
      expect((await t.digest.view("app")).items.map((i) => [i.kind, i.ref])).toEqual([
        ["decision", "D-1"],
        ["failure", "APP-3"],
        ["parked", "APP-6"],
      ]);
      expect(expiredAt(t, "D-1")?.expired_at).toBeNull();
    });

    it("follows the setting's value", async () => {
      const t = setup(2);
      t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
      t.at(4, 7);
      expect((await t.digest.view("app")).items).toHaveLength(1);
      t.at(6, 7);
      expect((await t.digest.view("app")).items).toEqual([]);
    });

    it("reopens an expired item recorded again, without its expiry", async () => {
      const t = setup();
      t.digest.recordKept("app", { id: "APP-7", title: "Card APP-7" }, "too vague");
      t.at(11, 7);
      expect((await t.digest.view("app")).items).toEqual([]);
      t.digest.recordKept("app", { id: "APP-7", title: "Card APP-7" }, "still vague");
      expect((await t.digest.view("app")).items.map((i) => i.ref)).toEqual(["kept:APP-7"]);
      expect(expiredAt(t, "kept:APP-7")?.expired_at).toBeNull();
    });
  });

  it("reaches inbox zero item by item or in a batch, and refuses items that are not open", async () => {
    const t = setup();
    t.sources.decisions.push(decision("D-1"), decision("D-2"));
    t.sources.actions.push(action("U-1"));
    const [first] = (await t.digest.view("app")).items;
    expect(t.digest.acknowledge("app", [first?.id ?? 0])).toEqual([first?.id]);
    expect(() => t.digest.acknowledge("app", [first?.id ?? 0])).toThrow("not open items");
    expect((await t.digest.view("app")).items).toHaveLength(2);
    expect(t.digest.acknowledge("app", "all")).toHaveLength(2);
    expect((await t.digest.view("app")).items).toEqual([]);
  });

  it("is sent once when the sleep period ends, and not on a day with no new items", async () => {
    const t = setup();
    t.sources.decisions.push(decision("D-1"));
    expect(await t.digest.maybeSend()).toEqual([]); // still asleep
    t.at(3, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    expect(t.sent[0]?.body).toContain("Decisions to audit");
    expect(await t.digest.maybeSend()).toEqual([]); // once a day

    // The next night brings nothing new: D-1 is still open, but it was in yesterday's digest.
    t.at(4, 7);
    await t.digest.maybeSend();
    t.at(4, 8, 30);
    expect(await t.digest.maybeSend()).toEqual([]);
    expect(t.sent).toHaveLength(1);
  });

  it("is sent at the configured time instead, when there is one", async () => {
    const t = setup(new Db(":memory:"), "10:00");
    t.sources.actions.push(action("U-1"));
    t.at(3, 9, 59);
    expect(await t.digest.maybeSend()).toEqual([]);
    t.at(3, 10, 0);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
  });

  it("keeps its items and when it was last sent across a restart", async () => {
    const db = new Db(":memory:");
    const before = setup(db);
    before.sources.decisions.push(decision("D-1"));
    await before.digest.maybeSend(); // asleep: remembers the period
    const after = setup(db);
    after.sources.decisions.push(decision("D-1"));
    after.at(3, 8, 30);
    expect(await after.digest.maybeSend()).toEqual(["app"]);
    expect((await after.digest.view("app")).items.map((i) => i.ref)).toEqual(["D-1"]);
  });

  it("says the latest sent digest is unopened until the user opens it, and links to it", async () => {
    const t = setup();
    t.sources.decisions.push(decision("D-1"));
    expect((await t.digest.view("app")).unopened).toBe(false);
    await t.digest.maybeSend(); // asleep
    t.at(3, 8, 30);
    await t.digest.maybeSend();
    expect(t.sent[0]?.url).toBe("/p/app/digest");
    expect((await t.digest.view("app")).unopened).toBe(true);
    t.digest.open("app");
    expect((await t.digest.view("app")).unopened).toBe(false);
  });

  it("shows the week's flow numbers with their denominators, after what waits for the user", async () => {
    const t = setup();
    t.at(3, 8, 30);
    t.db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at)
       VALUES ('s1', 'app', 'fang', 'ended', 't', 'APP-4', 'fake', 'x', 'x', ?)`,
      new Date(2026, 11, 3, 8, 0).toISOString(),
    );
    t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
    const view = await t.digest.view("app");
    expect(view.flow).toEqual(t.digest.flow("app"));
    const text = digestText(view);
    expect(text).toContain("Last 7 days:\n  merge rate 100% (1 of 1 cards)");
    expect(text).toContain("unattended 100% (1 of 1 merged cards)");
    expect(text.indexOf("Merged (1)")).toBeLessThan(text.indexOf("Last 7 days:"));
  });

  it("says nothing about the week when there is nothing to measure", async () => {
    const t = setup();
    expect(digestText(await t.digest.view("app"))).toBe("Nothing waits for you.");
  });

  it("records opens and swaps per day as open rate and veto rate", async () => {
    const t = setup();
    t.sources.decisions.push(decision("D-1"));
    await t.digest.maybeSend(); // asleep
    t.at(3, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    t.digest.open("app");
    t.digest.recordAudit("app", "D-1", "swapped");
    t.digest.recordAudit("app", "D-2", "accepted");
    expect(t.digest.stats("app")).toEqual([
      { day: "2026-12-03", sent: 1, opened: 1, openRate: 1, audited: 2, swapped: 1, vetoRate: 0.5 },
    ]);
  });
});

describe("releases in the digest (HEART-110)", () => {
  it("records a promotion as an action to undo and a major as a note, and a sync keeps them", async () => {
    const t = setup();
    t.digest.recordRelease("app", {
      tag: "v0.4.0",
      title: "v0.3.5 promoted to stable v0.4.0",
      detail: "ran 96 hours healthy",
      undoable: true,
    });
    t.digest.recordRelease("app", {
      tag: "v1.0.0",
      title: "Major release v1.0.0",
      detail: "on your command",
      undoable: false,
    });
    await t.digest.sync("app");
    const view = await t.digest.view("app");
    expect(view.items.map((i) => [i.kind, i.ref, i.verbs])).toEqual([
      ["action", "release:v0.4.0", ["undo"]],
      ["note", "release:v1.0.0", []],
    ]);
  });
});

describe("the sweep section (HEART-126)", () => {
  const sweep = {
    open: [
      {
        id: 4,
        title: "Stale flag",
        path: "docs/ops.md",
        detail: "names --old",
        kind: "docs",
        card: "APP-1",
        reason: "docs",
        failures: 0,
        createdAt: "2026-12-03T00:00:00.000Z",
      },
    ],
    metrics: {
      findings: 6,
      merged: 4,
      findingsPerMergedCard: 1.5,
      sweeps: 2,
      sweptItems: 7,
      itemsPerSweep: 3.5,
      ended: 8,
      obsolete: 2,
      obsoleteShare: 0.25,
    },
  };

  it("shows the open ledger and its metrics in the digest", async () => {
    const t = setup();
    t.sources.sweep = sweep;
    expect((await t.digest.view("app")).sweep).toEqual(sweep);
  });

  it("lists each open item with promote and drop, then the metrics, in the digest's text", async () => {
    const t = setup();
    t.sources.sweep = sweep;
    expect(digestText(await t.digest.view("app"))).toContain(
      [
        "Sweep ledger (1 open):",
        "  sweep #4 Stale flag (docs/ops.md) [promote, drop]",
        "  1.5 findings per merged card this week (6/4), 3.5 items per sweep, 25% obsolete",
      ].join("\n"),
    );
  });

  it("leaves the section out of the text while the ledger never held anything", async () => {
    const t = setup();
    t.sources.sweep = {
      open: [],
      metrics: { ...sweep.metrics, findings: 0, sweeps: 0, sweptItems: 0, ended: 0, obsolete: 0 },
    };
    expect(digestText(await t.digest.view("app"))).not.toContain("Sweep ledger");
  });
});
