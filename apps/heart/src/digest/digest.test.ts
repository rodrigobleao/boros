import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Card, type Decision, SettingsSchema, SloReportView, type UndoEntry } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { Db } from "../db/database";
import type { Heart } from "../heart";
import { recordOpened } from "../pipeline/review";
import { createApp } from "../server/app";
import { computeSlos } from "../slo/slo";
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

  it("keeps the risk each merged card merged at, and marks the high-risk ones in the text (boros#1594)", async () => {
    const t = setup();
    t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4", risk: "low" });
    t.digest.recordMerged("app", { id: "APP-5", title: "Card APP-5", risk: "high" });
    const view = await t.digest.view("app");
    expect(view.items.map((i) => [i.ref, i.detail])).toEqual([
      ["APP-4", "risk low: merged without waiting for the user"],
      ["APP-5", "risk high: merged without waiting for the user"],
    ]);
    expect(digestText(view)).toContain("Merged (2): APP-4, APP-5 (high risk)");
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

describe("card references in the digest (boros#848)", () => {
  async function digestOf(singleRepo: boolean) {
    const t = setup();
    t.sources.singleRepo = singleRepo;
    t.sources.stuck.push({
      card: { id: "web#3", title: "Login", status: "blocked" } as Card,
      why: "waits for web#2",
    });
    t.sources.idle.push("web#5 waits for web#4");
    t.digest.recordMerged("app", { id: "web#6", title: "Logout" });
    const view = await t.digest.view("app");
    return { view, text: digestText(view) };
  }

  it("shows cards as #number in a single-repo project", async () => {
    const { view, text } = await digestOf(true);
    expect(view.items.map((i) => [i.ref, i.title, i.detail])).toEqual([
      ["web#3", "#3 Login (blocked)", "waits for #2"],
      ["web#6", "Logout", ""],
    ]);
    expect(text).toMatch(/ {2}#\d+ #3 Login \(blocked\)\n {5}waits for #2/);
    expect(text).toContain("  #5 waits for #4");
    expect(text).toContain("Merged (1): #6");
  });

  it("shows cards as repo#number in a project of several repositories", async () => {
    const { text } = await digestOf(false);
    expect(text).toMatch(/ {2}#\d+ web#3 Login \(blocked\)\n {5}waits for web#2/);
    expect(text).toContain("  web#5 waits for web#4");
    expect(text).toContain("Merged (1): web#6");
  });
});

describe("pinned one-way decisions (HEART-147)", () => {
  const hard = (id: string, door: Decision["door"], reversalCost: Decision["reversalCost"]): Decision => ({
    ...decision(id),
    door,
    reversalCost,
  });

  it("pins one-way and high-reversal-cost decisions before every other item, in the view and the text", async () => {
    const t = setup();
    t.sources.stuck.push({ card: blocked, why: "CI failed" });
    t.sources.actions.push(action("U-1"));
    t.sources.decisions.push(decision("D-1"), hard("D-2", "one-way", "low"), hard("D-3", "two-way", "high"));
    const view = await t.digest.view("app");
    expect(view.items.map((i) => [i.ref, i.pinned])).toEqual([
      ["D-2", true],
      ["D-3", true],
      ["D-1", false],
      ["U-1", false],
      ["APP-3", false],
    ]);
    const text = digestText(view);
    expect(text.startsWith("Pinned decisions:\n")).toBe(true);
    const pinned = text.slice(0, text.indexOf("Decisions to audit:"));
    expect(pinned).toContain("D-2 · APP-1");
    expect(pinned).toContain("D-3 · APP-1");
    expect(pinned).not.toContain("D-1 · APP-1");
    expect(text.slice(text.indexOf("Decisions to audit:"))).not.toContain("D-2 · APP-1");
  });

  it("keeps a pinned decision on top as days pass, until it is accepted or swapped", async () => {
    const t = setup();
    t.sources.actions.push(action("U-1"));
    t.sources.decisions.push(hard("D-2", "one-way", "medium"));
    t.at(20, 9);
    expect((await t.digest.view("app")).items.map((i) => [i.ref, i.pinned])).toEqual([
      ["D-2", true],
      ["U-1", false],
    ]);
    // Accepted or swapped elsewhere, it leaves the provisional decisions and the inbox.
    t.sources.decisions.length = 0;
    const view = await t.digest.view("app");
    expect(view.items.map((i) => i.ref)).toEqual(["U-1"]);
    expect(digestText(view)).not.toContain("Pinned decisions");
  });

  it("says whether an item left the inbox by expiring", async () => {
    const t = setup();
    t.digest.recordMerged("app", { id: "APP-4", title: "Card APP-4" });
    const [open] = (await t.digest.view("app")).items;
    expect(open?.expired).toBe(false);
    t.db.run("UPDATE digest_items SET acknowledged_at = 'x', expired_at = 'x'");
    expect(t.digest.item(open?.id ?? 0)).toMatchObject({ open: false, expired: true });
  });
});

describe("the weekly summary of old provisional decisions (HEART-147)", () => {
  const made = (id: string, at: Date): Decision => ({ ...decision(id), createdAt: at.toISOString() });

  it("comes with the first digest a week after the previous one, counting decisions older than a week", async () => {
    const t = setup(new Db(":memory:"), "08:00");
    t.sources.decisions.push(made("D-1", new Date(2026, 10, 20, 12)), made("D-2", new Date(2026, 11, 3, 7)));
    t.at(3, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    const first = await t.digest.view("app");
    const d1 = first.items.find((i) => i.ref === "D-1")?.id ?? 0;
    expect(first.oldProvisional).toEqual({ count: 1, items: [d1] });
    expect(t.sent[0]?.body).toContain("1 provisional decisions older than a week");

    // The next days' digests carry no summary.
    t.sources.actions.push(action("U-1"));
    t.at(4, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    expect(t.sent[1]?.body).not.toContain("older than a week");
    expect((await t.digest.view("app")).oldProvisional).toBeNull();

    t.sources.actions.push(action("U-2"));
    t.at(9, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    expect(t.sent[2]?.body).not.toContain("older than a week");

    // A week after the previous summary, D-2 is old too.
    t.sources.actions.push(action("U-3"));
    t.at(10, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    const d2 = (await t.digest.view("app")).items.find((i) => i.ref === "D-2")?.id ?? 0;
    expect((await t.digest.view("app")).oldProvisional).toEqual({ count: 2, items: [d1, d2] });
    expect(t.sent[3]?.body).toContain("2 provisional decisions older than a week");
  });

  it("is null when no provisional decision is older than a week, and comes once one is", async () => {
    const t = setup(new Db(":memory:"), "08:00");
    t.sources.decisions.push(made("D-1", new Date(2026, 11, 2, 12)));
    t.at(3, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    expect((await t.digest.view("app")).oldProvisional).toBeNull();
    expect(t.sent[0]?.body).not.toContain("older than a week");

    // No summary was sent yet: the first digest that has an old decision carries it.
    t.sources.actions.push(action("U-1"));
    t.at(10, 8, 30);
    expect(await t.digest.maybeSend()).toEqual(["app"]);
    expect(t.sent[1]?.body).toContain("1 provisional decisions older than a week");
  });

  it("leaves out decisions accepted or swapped since", async () => {
    const t = setup(new Db(":memory:"), "08:00");
    t.sources.decisions.push(made("D-1", new Date(2026, 10, 20, 12)));
    t.at(3, 8, 30);
    await t.digest.maybeSend();
    expect((await t.digest.view("app")).oldProvisional?.count).toBe(1);
    t.sources.decisions.length = 0;
    expect((await t.digest.view("app")).oldProvisional).toBeNull();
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

describe("incidents in the digest (boros#1237)", () => {
  it("keeps one note per incident, updated by its later changes and kept by a sync", async () => {
    const t = setup();
    t.digest.recordIncident("app", {
      id: 7,
      card: null,
      title: "Incident (warning, open): Sessions fail to start",
      detail: "the heart failed to start its sessions (1 occurrence)",
    });
    t.digest.recordIncident("app", {
      id: 7,
      card: null,
      title: "Incident (warning, resolved): Sessions fail to start",
      detail: "the heart failed to start its sessions (4 occurrences)",
    });
    await t.digest.sync("app");
    const view = await t.digest.view("app");
    expect(view.items.map((i) => [i.kind, i.ref, i.title, i.detail])).toEqual([
      [
        "note",
        "incident:7",
        "Incident (warning, resolved): Sessions fail to start",
        "the heart failed to start its sessions (4 occurrences)",
      ],
    ]);
    expect(digestText(view)).toContain("the heart failed to start its sessions (4 occurrences)");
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

describe("boros's SLOs (boros#1200)", () => {
  const NOW = Date.parse("2026-12-10T12:00:00.000Z");
  const HOUR = 60 * 60_000;
  /** A real SLO report over 7-day windows: one blocked card was remedied too late, so `blocked` is burned. */
  const report = () =>
    computeSlos(
      {
        now: NOW,
        decisions: [
          { project: "boros", card: "boros#1", askedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR, answered: true },
        ],
        release: { releases: [], starts: [], busy: [] },
        board: { samples: [], offline: [] },
        ready: { waits: [], excused: [] },
        blocked: [{ project: "boros", card: "boros#2", blockedAt: NOW - 5 * HOUR, remediedAt: NOW - HOUR }],
      },
      defaults.slo,
    );

  it("shows each SLO over its 7-day window in the digest's view and text", async () => {
    const t = setup();
    t.sources.slo = report();
    const view = await t.digest.view("app");
    expect(view.slo?.slos.map((s) => [s.id, s.burned])).toEqual([
      ["decisions", false],
      ["release", false],
      ["board", false],
      ["ready", false],
      ["blocked", true],
    ]);
    const text = digestText(view);
    expect(text).toContain("SLOs (7-day window): error budget burned, features yield to fixes:");
    expect(text).toContain(
      `  decisions 100% (target ${Math.round(defaults.slo.decisions.target * 1000) / 10}%), 0/1 bad, 100% budget left`,
    );
    expect(text).toMatch(/ {2}blocked 0% \(target [\d.]+%\), 1\/1 bad, 0% budget left — BURNED/);
  });

  it("leaves the SLO section out of a digest without a report", async () => {
    const t = setup();
    const view = await t.digest.view("app");
    expect(view.slo).toBeUndefined();
    expect(digestText(view)).not.toContain("SLOs");
  });

  it("serves the SLO report to the UI at GET /api/slo", async () => {
    const slo = report();
    let ready = false;
    const heart = { sloReport: async () => (ready ? slo : null) };
    const { app } = createApp({
      heart: heart as unknown as Heart,
      settings: {} as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
    });
    expect((await app.request("/api/slo")).status).toBe(503);
    ready = true;
    const res = await app.request("/api/slo");
    expect(res.status).toBe(200);
    const body = SloReportView.parse(await res.json());
    expect(body).toEqual(slo);
    expect(body.slos.find((s) => s.id === "blocked")?.burned).toBe(true);
  });
});

describe("features under a burned error budget (boros#1399)", () => {
  it("shows one note per burn with how many features yielded to fixes and ran under the limit, updated as they grow", async () => {
    const t = setup();
    const since = "2026-12-18T10:00:00.000Z";
    t.digest.recordBudgetYield("app", { since, yielded: ["APP-1"], ran: [] }, 1);
    t.digest.recordBudgetYield("app", { since, yielded: ["APP-1", "APP-3"], ran: ["APP-2"] }, 1);
    const notes = (await t.digest.view("app")).items.filter((i) => i.kind === "note");
    expect(notes.map((n) => [n.title, n.detail])).toEqual([
      [
        "Features yield to fixes while the error budget burns",
        `2 feature(s) yielded to fixes, 1 ran under the limit of 1 (slo.burnFeatureSlots) since ${since}`,
      ],
    ]);
  });
});

describe("idle minutes by hold cause (boros#1424)", () => {
  it("shows one note per day with the idle minutes by hold cause, updated as they accrue", async () => {
    const t = setup();
    t.digest.recordIdleMinutes("app", { day: "2026-12-18", byCause: { "main red": 4 } });
    t.digest.recordIdleMinutes("app", { day: "2026-12-18", byCause: { "main red": 12, "shared file": 3.4 } });
    const notes = (await t.digest.view("app")).items.filter((i) => i.kind === "note");
    expect(notes.map((n) => [n.title, n.detail])).toEqual([
      [
        "Idle minutes by hold cause",
        "Idle with Ready work on 2026-12-18, by hold cause: main red 12 min, shared file 3 min",
      ],
    ]);
  });
});

describe("review findings opened after the first review (boros#1522)", () => {
  it("shows the week's share of them in the digest, split into unchanged code and code a fix changed", async () => {
    const t = setup();
    t.at(3, 9);
    const key = { project: "app", card: "APP-1", pr: 2 };
    const now = new Date(2026, 11, 3, 8, 0);
    recordOpened(t.db, key, 1, now, [
      { id: 1, code: "first" },
      { id: 2, code: "first" },
    ]);
    recordOpened(t.db, key, 2, now, [
      { id: 3, code: "unchanged" },
      { id: 4, code: "fixed" },
    ]);
    recordOpened(t.db, { ...key, project: "web" }, 2, now, [{ id: 1, code: "fixed" }]);
    const view = await t.digest.view("app");
    expect(view.lateFindings).toMatchObject({ opened: 4, late: 2, unchanged: 1, fixed: 1, lateShare: 0.5 });
    expect(digestText(view)).toContain(
      "Review findings opened after the first review: 50% (2/4); in unchanged code 25% (1), in code a fix changed 25% (1)",
    );
  });

  it("says nothing of them when no finding was opened", async () => {
    const t = setup();
    expect(digestText(await t.digest.view("app"))).not.toContain("Review findings opened");
  });
});

describe("the Grooming section (boros#1190)", () => {
  const path = [
    { rank: 1, card: "APP-7", title: "Unblocks two", unblocks: 2, waitsFor: [] },
    { rank: 2, card: "APP-8", title: "Waits", unblocks: 0, waitsFor: ["APP-9 (backlog)"] },
  ];

  it("lists grooming's actions, each with its undo, and its notes, with the ranked critical path of the Ready cards", async () => {
    const t = setup();
    t.sources.actions.push(action("U-1"), action("U-2"));
    t.sources.grooming = { actions: ["U-2"], criticalPath: path };
    t.digest.recordNote("app", {
      ref: "grooming-refused:x",
      title: "Grooming refused set_priority",
      detail: "grooming never changes priorities",
    });
    const view = await t.digest.view("app");
    const groomed = view.items.filter((i) => view.grooming?.items.includes(i.id));
    expect(groomed.map((i) => [i.kind, i.ref, i.verbs])).toEqual([
      ["action", "U-2", ["undo"]],
      ["note", "grooming-refused:x", []],
    ]);
    expect(view.grooming?.criticalPath).toEqual(path);
    const text = digestText(view);
    const [actions, grooming] = [text.indexOf("Actions to undo:"), text.indexOf("Grooming:")];
    expect(actions).toBeGreaterThanOrEqual(0);
    expect(grooming).toBeGreaterThan(actions);
    // U-1 is no grooming action: it stays under Actions to undo, and the grooming note leaves Notes.
    expect(text.slice(actions, grooming)).toContain("U-1");
    expect(text.slice(actions, grooming)).not.toContain("U-2");
    expect(text).not.toContain("Notes:");
    expect(text.slice(grooming)).toContain("U-2 · APP-2: cancel_card [undo]");
    expect(text.slice(grooming)).toContain("Grooming refused set_priority");
    expect(text).toContain("Critical path (2 Ready):");
    expect(text).toContain("1. APP-7 Unblocks two, unblocks 2");
    expect(text).toContain("2. APP-8 Waits, waits for APP-9 (backlog)");
  });

  it("says in its Grooming section why no grooming ran on a night", async () => {
    const t = setup();
    t.sources.grooming = { actions: [], criticalPath: path };
    t.digest.recordNote("app", {
      ref: "grooming-skipped:2026-12-02T23:00",
      title: "Grooming: no session tonight",
      detail: "the kill switch covers app: testing",
    });
    const text = digestText(await t.digest.view("app"));
    expect(text).toContain("Grooming:");
    expect(text).toContain("Grooming: no session tonight");
    expect(text).toContain("the kill switch covers app: testing");
  });

  it("leaves the section and the critical path out while grooming left nothing open", async () => {
    const t = setup();
    t.sources.actions.push(action("U-1"));
    t.sources.grooming = { actions: [], criticalPath: path };
    const view = await t.digest.view("app");
    expect(view.grooming).toBeUndefined();
    expect(digestText(view)).not.toContain("Critical path");
  });
});
