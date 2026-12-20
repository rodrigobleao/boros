import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type Settings } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { brain, newCard, setup, stopHeart, until } from "../../test/heart-setup";
import { digestText } from "../digest/digest";
import {
  Grooming,
  type GroomingDeps,
  type GroomingStart,
  groomingInstructions,
  groomingRuns,
  nightKey,
  nightOf,
  recordGroomingRun,
  runsKey,
} from "./grooming";
import { groomingProject } from "./grooming-guard";

afterEach(stopHeart);

/** Every day awake from 07:00 to 23:00, asleep otherwise. */
const NIGHTS: Pick<Settings["notifications"], "schedule" | "defaultPeriod"> = {
  defaultPeriod: "sleep",
  schedule: [
    { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "07:00", to: "23:00", period: "awake" },
  ],
};

/** A local time on a Monday (2026-12-14) or the days after it. */
const at = (day: number, hh: number, mm = 0): Date => new Date(2026, 11, 14 + day, hh, mm);

function fakes(opts: { hold?: (project: string) => string | null; projects?: string[] } = {}) {
  let now = at(0, 23, 30);
  const kv = new Map<string, string>();
  const started: GroomingStart[] = [];
  const notes: Array<{ project: string; ref: string; title: string; detail: string }> = [];
  const ended: string[] = [];
  const replies = new Map<string, (r: { text: string; isError: boolean }) => void>();
  const deps: GroomingDeps = {
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => now,
    settings: () => ({
      notifications: { ...NIGHTS } as Settings["notifications"],
      loops: { dailyCardCap: 5 },
    }),
    brain,
    projects: () => opts.projects ?? ["app"],
    hold: opts.hold ?? (() => null),
    start: (spec) => void started.push(spec),
    send: (id) => new Promise((resolve) => replies.set(id, resolve)),
    end: (id) => void ended.push(id),
    record: (project, note) => void notes.push({ project, ...note }),
    warn: () => {},
  };
  return {
    grooming: new Grooming(deps),
    kv,
    started,
    notes,
    ended,
    replies,
    setNow: (d: Date) => {
      now = d;
    },
  };
}

describe("nightOf", () => {
  it("names a night by when its sleep period began, after midnight too", () => {
    expect(nightOf(at(0, 12), NIGHTS)).toBeNull();
    expect(nightOf(at(0, 23, 30), NIGHTS)).toBe("2026-12-14T23:00");
    expect(nightOf(at(1, 3, 15), NIGHTS)).toBe("2026-12-14T23:00");
    expect(nightOf(at(1, 23, 1), NIGHTS)).toBe("2026-12-15T23:00");
  });
});

describe("nightly grooming loop", () => {
  it("starts exactly one grooming run per project and night, with the backlog review as instructions", () => {
    const f = fakes({ projects: ["app", "other"] });
    expect(f.grooming.tick()).toEqual(["app", "other"]);
    f.setNow(at(1, 2));
    expect(f.grooming.tick()).toEqual([]);
    expect(f.started.map((s) => s.project)).toEqual(["app", "other"]);
    const protocol = readFileSync(join(brain, "protocols", "backlog-review.md"), "utf8").trim();
    expect(f.started[0]?.instructions.startsWith(protocol)).toBe(true);
    expect(f.started[0]?.instructions).toContain(
      readFileSync(join(brain, "analyses", "backlog.md"), "utf8").trim(),
    );
  });

  it("starts nothing outside the sleep period", () => {
    const f = fakes();
    f.setNow(at(0, 15));
    expect(f.grooming.tick()).toEqual([]);
    expect(f.started).toEqual([]);
  });

  it("does not groom a project twice in one night after a restart", () => {
    const f = fakes();
    f.grooming.tick();
    const again = new Grooming({
      kv: { get: (k) => f.kv.get(k) ?? null, set: (k, v) => void f.kv.set(k, v) },
      now: () => at(1, 1),
      settings: () => ({
        notifications: { ...NIGHTS } as Settings["notifications"],
        loops: { dailyCardCap: 5 },
      }),
      brain,
      projects: () => ["app"],
      hold: () => null,
      start: () => {
        throw new Error("started twice");
      },
      send: async () => ({ text: "", isError: false }),
      end: () => {},
      record: () => {},
      warn: () => {},
    });
    expect(again.tick()).toEqual([]);
    expect(f.kv.get(nightKey("app"))).toBe("2026-12-14T23:00");
  });

  it("grooms again the next night", async () => {
    const f = fakes();
    f.grooming.tick();
    for (const resolve of f.replies.values()) resolve({ text: "done", isError: false });
    await f.grooming.idle();
    f.setNow(at(1, 23, 5));
    expect(f.grooming.tick()).toEqual(["app"]);
  });

  it("starts no run for a held project and records the reason for the digest", () => {
    const f = fakes({ hold: () => "the circuit breaker of app is open" });
    expect(f.grooming.tick()).toEqual([]);
    expect(f.started).toEqual([]);
    expect(f.notes).toEqual([
      {
        project: "app",
        ref: "grooming-skipped:2026-12-14T23:00",
        title: "Grooming: no session tonight",
        detail: "the circuit breaker of app is open",
      },
    ]);
    // Not tried again later that night.
    f.setNow(at(1, 1));
    f.grooming.tick();
    expect(f.notes).toHaveLength(1);
  });

  it("waits for room in the operator's budget, then charges its turn to it", async () => {
    let room: string | null = "the operator's turn budget is used up";
    const charged: Array<[number, number | undefined]> = [];
    const kv = new Map<string, string>();
    const started: string[] = [];
    const grooming = new Grooming({
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
      now: () => at(0, 23, 30),
      settings: () => ({
        notifications: { ...NIGHTS } as Settings["notifications"],
        loops: { dailyCardCap: 5 },
      }),
      brain,
      projects: () => ["app"],
      hold: () => null,
      budget: { hold: () => room, charge: (tokens, turns) => void charged.push([tokens, turns]) },
      start: (spec) => void started.push(spec.project),
      send: async () => ({ text: "done", isError: false, tokens: 1200 }),
      end: () => {},
      record: () => {},
      warn: () => {},
    });
    expect(grooming.tick()).toEqual([]);
    expect(kv.get(nightKey("app"))).toBeUndefined();
    room = null;
    expect(grooming.tick()).toEqual(["app"]);
    await grooming.idle();
    expect(charged).toEqual([
      [0, undefined],
      [1200, 0],
    ]);
  });

  it("holds the digest until its run ends, then ends the session", async () => {
    const f = fakes();
    f.grooming.tick();
    expect(f.grooming.holdsDigest()).toBe(true);
    const id = f.started[0]?.id ?? "";
    f.replies.get(id)?.({ text: "Groomed: nothing to change.", isError: false });
    await f.grooming.idle();
    expect(f.grooming.holdsDigest()).toBe(false);
    expect(f.ended).toEqual([id]);
  });

  it("records a run that fails in the digest", async () => {
    const f = fakes();
    f.grooming.tick();
    f.replies.get(f.started[0]?.id ?? "")?.({ text: "the runtime failed", isError: true });
    await f.grooming.idle();
    expect(f.notes.map((n) => n.title)).toEqual(["Grooming did not finish"]);
  });

  it("composes its instructions from the shared review files, never a copy", () => {
    expect(groomingInstructions(brain)).toContain("# Backlog review");
  });
});

describe("grooming runs kept for the digest", () => {
  it("keeps each run's session, a week of them, so the digest finds its actions", () => {
    const f = fakes({ projects: ["app"] });
    f.grooming.tick();
    expect(groomingRuns({ get: (k) => f.kv.get(k) ?? null }, "app")).toEqual([
      { night: "2026-12-14T23:00", session: f.started[0]?.id, at: at(0, 23, 30).toISOString() },
    ]);
    const kv = {
      get: (k: string) => f.kv.get(k) ?? null,
      set: (k: string, v: string) => void f.kv.set(k, v),
    };
    for (let i = 0; i < 9; i++)
      recordGroomingRun(kv, "app", { night: `n${i}`, session: `s${i}`, at: "x" }, () => {});
    expect(groomingRuns(kv, "app").map((r) => r.session)).toEqual(["s2", "s3", "s4", "s5", "s6", "s7", "s8"]);
  });

  it("starts an unreadable record over with a warning, and reading it names the project", () => {
    const kv = new Map([[runsKey("app"), "{not json"]]);
    const store = { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) };
    expect(() => groomingRuns(store, "app")).toThrow("the grooming runs of app are unreadable");
    const warned: string[] = [];
    recordGroomingRun(store, "app", { night: "n", session: "s", at: "x" }, (l) => warned.push(l));
    expect(groomingRuns(store, "app").map((r) => r.session)).toEqual(["s"]);
    expect(warned[0]).toContain("starting the record over");
  });
});

describe("nightly grooming in the heart", () => {
  const GROOMING = "# Backlog review";

  async function nightHeart(now: { at: Date }) {
    const t = setup(
      {
        respond: (opts) => (opts.instructions.includes(GROOMING) ? "Groomed: APP-2 was a duplicate." : "ok"),
        // The grooming session acts through the head's card tools in its turn.
        inspect: (opts, _text, turn) =>
          opts.instructions.includes(GROOMING) && turn === 0
            ? [
                { tool: "boros_cancel_card", input: { card: "APP-2", reason: "duplicate of APP-1" } },
                {
                  tool: "boros_set_priority",
                  input: { cards: [{ card: "APP-1", priority: "high" }], reason: "more urgent" },
                },
              ]
            : undefined,
      },
      undefined,
      { now: () => now.at },
    );
    t.settings.update({ notifications: NIGHTS });
    for (const id of ["APP-1", "APP-2"])
      await t.backend.createCard(
        t.heart.projects.get("app"),
        Card.parse({
          ...newCard(id, { title: "Retry failed cards" }),
          project: "app",
          status: "ready",
          createdAt: at(-3, 10).toISOString(),
        }),
      );
    await t.heart.cards(t.heart.projects.get("app"));
    return t;
  }

  it("runs grooming as an operator runbook: a session of its own that acts through the guarded card tools", async () => {
    const now = { at: at(0, 23, 30) };
    const t = await nightHeart(now);
    await t.heart.tick();
    await until(() => t.fake.sessions.some((s) => s.instructions.includes(GROOMING)));
    await t.heart.grooming.idle();
    const index = t.fake.sessions.findIndex((s) => s.instructions.includes(GROOMING));
    const session = t.fake.sessions[index];
    expect(session?.instructions.startsWith("# Backlog review")).toBe(true);
    // No chat of its own, routed by the planning row, marked as grooming so its actions pass the guard, ended after.
    const row = t.db.get<{ id: string; kind: string; role: string; state: string }>(
      "SELECT id, kind, role, state FROM sessions WHERE title = 'Nightly grooming'",
    );
    expect(row).toMatchObject({ kind: "rescue", role: "planning" });
    expect(row?.state).not.toBe("running");
    expect(groomingProject(t.db, row?.id)).toBe("app");
    const calls = t.fake.inspections.filter((c) => c.session === index);
    expect(calls.map((c) => c.tool)).toEqual(["boros_cancel_card", "boros_set_priority"]);
    expect(calls[1]?.output).toContain("refused");
    expect((await t.heart.cards(t.heart.projects.get("app"))).find((c) => c.id === "APP-2")?.status).toBe(
      "cancelled",
    );
    // Once a night: a later tick that night starts nothing more.
    now.at = at(1, 3);
    await t.heart.tick();
    expect(t.fake.sessions.filter((s) => s.instructions.includes(GROOMING))).toHaveLength(1);
  });

  it("finishes grooming before the project's digest is sent", async () => {
    // Late in the night: the sleep period ends while the run goes on, well within how long a run may hold the digest.
    const now = { at: at(1, 6, 30) };
    const t = await nightHeart(now);
    // The grooming turn waits until the test lets it answer.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = t.heart.sessions.send.bind(t.heart.sessions);
    t.heart.sessions.send = async (...args: Parameters<typeof send>) => {
      if (t.heart.grooming.isRun(args[0])) await gate;
      return send(...args);
    };
    await t.heart.tick();
    expect(t.heart.grooming.holdsDigest()).toBe(true);
    t.heart.digest.recordNote("app", { ref: "test:fresh", title: "Something new", detail: "for the digest" });
    const sent = () => t.db.all("SELECT seq FROM digests WHERE project = 'app'").length;
    // The sleep period ends while grooming still runs: the digest waits for it.
    now.at = at(1, 7, 30);
    await t.heart.tick();
    expect(sent()).toBe(0);
    release();
    await t.heart.grooming.idle();
    await t.heart.tick();
    expect(sent()).toBe(1);
  });

  it("starts no grooming session while the kill switch covers the project, and says why in the digest", async () => {
    const now = { at: at(0, 23, 30) };
    const t = await nightHeart(now);
    t.heart.safety.engage("app", "testing the kill switch");
    await t.heart.tick();
    expect(t.fake.sessions.some((s) => s.instructions.includes(GROOMING))).toBe(false);
    const note = t.db.get<{ title: string; detail: string }>(
      "SELECT title, detail FROM digest_items WHERE project = 'app' AND ref LIKE 'grooming-skipped:%'",
    );
    expect(note?.title).toBe("Grooming: no session tonight");
    expect(note?.detail).toContain("kill switch");
  });

  it("starts no grooming session while the project's circuit breaker is open, and says why in the digest", async () => {
    const now = { at: at(0, 23, 30) };
    const t = await nightHeart(now);
    const breakers = t.heart.safety.breakers;
    const isOpen = breakers.isOpen.bind(breakers);
    breakers.isOpen = (project: string) => project === "app" || isOpen(project);
    await t.heart.tick();
    expect(t.fake.sessions.some((s) => s.instructions.includes(GROOMING))).toBe(false);
    const note = t.db.get<{ detail: string }>(
      "SELECT detail FROM digest_items WHERE project = 'app' AND ref LIKE 'grooming-skipped:%'",
    );
    expect(note?.detail).toBe("the circuit breaker of app is open");
  });
  it("runs each action at once into the undo log and lists it in the next digest's Grooming section with its undo and the critical path", async () => {
    const now = { at: at(0, 23, 30) };
    const t = await nightHeart(now);
    await t.heart.tick();
    await until(() => t.fake.sessions.some((s) => s.instructions.includes(GROOMING)));
    await t.heart.grooming.idle();
    // Ran at once and written to the undo log.
    const cancel = t.db.get<{ id: string }>(
      "SELECT id FROM undo_log WHERE project = 'app' AND card_id = 'APP-2' AND action = 'cancel_card'",
    );
    expect(cancel).toBeDefined();
    // An action of another chat that night is no grooming action.
    const other = t.heart.audit("app", "APP-1", "update_card", "Update APP-1 (title)", null);
    const view = await t.heart.digestOf("app");
    const groomed = view.items.filter((i) => view.grooming?.items.includes(i.id));
    expect(groomed.filter((i) => i.kind === "action").map((i) => [i.ref, i.verbs])).toEqual([
      [cancel?.id, ["undo"]],
    ]);
    expect(groomed.some((i) => i.ref === other.id)).toBe(false);
    // The refused set_priority is listed with its reason.
    expect(groomed.some((i) => i.kind === "note" && i.detail.includes("priorit"))).toBe(true);
    expect(view.grooming?.criticalPath.map((e) => [e.rank, e.card])).toEqual([[1, "APP-1"]]);
    const text = digestText(view);
    expect(text).toContain("Grooming:");
    expect(text).toContain("Critical path (1 Ready):");
    // Undone per action from the digest.
    const item = groomed.find((i) => i.ref === cancel?.id);
    expect(await t.heart.digestAct("app", item?.id ?? -1, "undo")).toContain(`${cancel?.id} undone`);
    expect((await t.heart.cards(t.heart.projects.get("app"))).find((c) => c.id === "APP-2")?.status).toBe(
      "ready",
    );
  });

  it("says in the digest's Grooming section why no grooming ran while the kill switch covers the project", async () => {
    const now = { at: at(0, 23, 30) };
    const t = await nightHeart(now);
    t.heart.safety.engage("app", "testing the kill switch");
    try {
      await t.heart.tick();
      const text = digestText(await t.heart.digestOf("app"));
      const section = text.slice(text.indexOf("Grooming:"));
      expect(text.indexOf("Grooming:")).toBeGreaterThanOrEqual(0);
      expect(section).toContain("Grooming: no session tonight");
      expect(section).toContain("kill switch");
    } finally {
      t.heart.safety.release("app");
    }
  });
});
