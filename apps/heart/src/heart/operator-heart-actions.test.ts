import { Card, type DoctorResult, type HeartUpdateResult } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { heartDoctor } from "../cli/doctor";
import { Heart } from "../heart";
import { HEART_RESTART_KEY, LAST_RESTART_KEY } from "./actions";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

/**
 * A project whose Boros Head answers "do it" with the action `say` set, on a heart whose clock the test moves and whose
 * service controller is a fake that counts restarts.
 */
function heartSetup() {
  let headAction: unknown = null;
  const clock = { now: new Date("2026-12-12T10:00:00.000Z") };
  const restarts: string[] = [];
  /** While set, fangs hang until interrupted: a running card outlives the restart. */
  const hold = { fangs: false };
  const env = setup(
    {
      hang: (opts) => hold.fangs && opts.level !== "planner" && opts.level !== "investigator",
      respond: (opts, text) => {
        if (opts.level === "planner") {
          if (text.endsWith("do it") && headAction) return `On it.\n${block(headAction)}`;
          return "Let us talk about it.";
        }
        if (opts.level === "investigator")
          return '```boros-verdict\n{"verdict":"approve","findings":[]}\n```';
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => clock.now, update: { restart: () => restarts.push("restart") } },
  );
  const head = env.heart.head("app");
  const say = async (action: unknown, heart: Heart = env.heart) => {
    headAction = action;
    await heart.chat(head.id, "do it");
    headAction = null;
  };
  const entries = () => env.heart.undoLog.list("app").filter((e) => e.card === "heart");
  const saidInChat = (text: string, heart: Heart = env.heart) => chatSays(heart, head.id, text);
  /** The next heart on the same database, as launchd starts it after the restart. */
  const restarted = (extra: Partial<ConstructorParameters<typeof Heart>[0]> = {}) => {
    env.heart.stop();
    const h = new Heart({ ...env.heart.d, ...extra });
    replaceHeart(h);
    return h;
  };
  const minutes = (n: number) => {
    clock.now = new Date(clock.now.getTime() + n * 60_000);
  };
  return { ...env, head, say, entries, saidInChat, restarted, restarts, clock, minutes, hold };
}

describe("restart_heart (HEART-157)", () => {
  it("without a session supervisor, checkpoints running cards before the restart and resumes them after it", async () => {
    const t = heartSetup();
    t.hold.fangs = true;
    t.backend.cards.set(
      "app/APP-1",
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-01T00:00:00Z" }),
    );
    await t.heart.bite("app", "APP-1");
    await until(() => t.heart.runningCards().length === 1);

    await t.say({ action: "restart_heart", reason: "the heart holds stale state" });
    expect(t.saidInChat("Restarting the heart through its service controller")).toBe(true);
    // No Face ID: the action runs at once, on the fake controller.
    await until(() => t.restarts.length === 1);
    expect(t.restarts).toEqual(["restart"]);
    const entry = t.entries().at(-1);
    expect(entry).toMatchObject({ action: "restart_heart", project: "app", undoable: false });
    expect(entry?.summary).toContain("the heart holds stale state");

    t.hold.fangs = false;
    const h = t.restarted();
    h.start(60_000);
    await until(() => t.saidInChat("The heart restarted as restart_heart asked", h));
    expect(t.saidInChat(`The heart restarted as restart_heart asked (${entry?.id})`, h)).toBe(true);
    expect(t.saidInChat("1 card(s) resume where they stopped", h)).toBe(true);
    expect(t.db.kvGet(HEART_RESTART_KEY)).toBe("");
  });

  it("refuses a restart within operator.restartMinIntervalMinutes of the last one, with the next allowed time", async () => {
    const t = heartSetup();
    await t.say({ action: "restart_heart", reason: "first" });
    await until(() => t.restarts.length === 1);
    t.minutes(10);
    await t.say({ action: "restart_heart", reason: "again" });
    expect(
      t.saidInChat(
        "restart_heart refused: the heart was restarted at 2026-12-12T10:00:00.000Z; the next restart is allowed at 2026-12-12T11:00:00.000Z",
      ),
    ).toBe(true);
    // Refused: nothing changed, nothing recorded.
    await new Promise((r) => setTimeout(r, 1_200));
    expect(t.restarts).toHaveLength(1);
    expect(t.entries()).toHaveLength(1);
    expect(t.db.kvGet(LAST_RESTART_KEY)).toBe("2026-12-12T10:00:00.000Z");

    // Past the interval, the next heart (on the same database) accepts it.
    t.minutes(51);
    const h = t.restarted();
    await t.say({ action: "restart_heart", reason: "past the interval" }, h);
    await until(() => t.restarts.length === 2);
    expect(t.restarts).toHaveLength(2);
  });

  it("refuses a restart that would cut a merge, and changes nothing", async () => {
    const t = heartSetup();
    t.heart.restartBlockers = () => ["a merge"];
    await t.say({ action: "restart_heart", reason: "now" });
    expect(t.saidInChat("restart_heart refused: a restart now would cut a merge")).toBe(true);
    expect(t.entries()).toHaveLength(0);
    expect(t.db.kvGet(LAST_RESTART_KEY)).toBeNull();
  });
});

describe("update_heart (HEART-157)", () => {
  it("says the newest release already runs, as a structured result, and audits it", async () => {
    const t = heartSetup();
    const current: HeartUpdateResult = {
      outcome: "current",
      release: "v0.4.46",
      why: "the heart already runs the newest version (v0.4.46)",
    };
    t.heart.updater.updateNow = async () => current;
    await t.say({ action: "update_heart", reason: "a release came out" });
    expect(t.saidInChat("The heart already runs the newest version (v0.4.46): nothing to update.")).toBe(
      true,
    );
    expect(t.saidInChat(JSON.stringify(current, null, 2))).toBe(true);
    expect(t.entries().at(-1)).toMatchObject({ action: "update_heart", undoable: false });
    // Nothing restarts: the next heart has nothing to tell.
    expect(t.db.kvGet(HEART_RESTART_KEY)).toBe("");
  });

  it("says why when the update fails", async () => {
    const t = heartSetup();
    const failed: HeartUpdateResult = {
      outcome: "failed",
      release: "v0.4.46",
      why: "pnpm install failed for v0.4.47",
    };
    t.heart.updater.updateNow = async () => failed;
    await t.say({ action: "update_heart", reason: "a release came out" });
    expect(
      t.saidInChat("The update failed: pnpm install failed for v0.4.47. The heart keeps running v0.4.46."),
    ).toBe(true);
    expect(t.saidInChat('"outcome": "failed"')).toBe(true);
  });

  it("restarts onto the newest release and tells the chat that asked once the next heart is up", async () => {
    const t = heartSetup();
    t.heart.updater.updateNow = async () => ({ outcome: "restarting", release: "v0.4.47", why: null });
    await t.say({ action: "update_heart", reason: "a release came out" });
    expect(t.saidInChat("Updating the heart to v0.4.47: it restarts now")).toBe(true);
    const entry = t.entries().at(-1);
    const h = t.restarted();
    h.start(60_000);
    await until(() => t.saidInChat("The heart restarted after update_heart", h));
    expect(t.saidInChat(`The heart restarted after update_heart (${entry?.id})`, h)).toBe(true);
  });
});

describe("run_doctor (HEART-157)", () => {
  it("runs doctor and the isolation test and returns their findings as a structured result", async () => {
    const t = heartSetup();
    const found: DoctorResult = {
      checks: [
        { status: "ok", text: "state folder /x, writable" },
        { status: "warn", text: "only 8.0 GB free on the state volume" },
      ],
      isolation: [{ runtime: "claude", passed: false, reasons: ["it read ~/.ssh"], log: "/tmp/log" }],
      problems: 1,
    };
    let runs = 0;
    const h = t.restarted({
      doctor: async () => {
        runs++;
        return found;
      },
    });
    await t.say({ action: "run_doctor", reason: "a fang could not reach the network" }, h);
    expect(runs).toBe(1);
    expect(
      t.saidInChat(
        "Doctor: 1 problem(s) (0 failed check(s), 1 warning(s)); isolation test: claude FAILED.",
        h,
      ),
    ).toBe(true);
    expect(t.saidInChat(JSON.stringify(found, null, 2), h)).toBe(true);
    const entry = h.undoLog.list("app").at(-1);
    expect(entry).toMatchObject({ action: "run_doctor", card: "heart", undoable: false });
    expect(entry?.summary).toContain("a fang could not reach the network");
  });

  it("reports a check or an isolation test that cannot run as a failed finding", async () => {
    const result = await heartDoctor({
      checks: () => [{ status: "ok", text: "git" }],
      runtimes: ["claude", "codex"],
      isolation: async (runtime) => {
        if (runtime === "codex") throw new Error("codex is not installed");
        return { passed: true, reasons: [], log: "/tmp/claude.log" };
      },
    });
    expect(result).toEqual({
      checks: [{ status: "ok", text: "git" }],
      isolation: [
        { runtime: "claude", passed: true, reasons: [], log: "/tmp/claude.log" },
        {
          runtime: "codex",
          passed: false,
          reasons: ["the isolation test could not run: codex is not installed"],
          log: "",
        },
      ],
      problems: 1,
    });
  });
});

describe("set_setting (HEART-157)", () => {
  it("changes a setting at once and says it needs no restart", async () => {
    const t = heartSetup();
    const from = t.settings.get().scheduler.maxAgents;
    await t.say({
      action: "set_setting",
      path: "scheduler.maxAgents",
      value: from + 1,
      reason: "more cards at once",
    });
    expect(t.settings.get().scheduler.maxAgents).toBe(from + 1);
    expect(t.saidInChat(`Set scheduler.maxAgents from ${from} to ${from + 1}. It applies at once.`)).toBe(
      true,
    );
    expect(t.saidInChat('"needsRestart": false')).toBe(true);
    const entry = t.entries().at(-1);
    expect(entry).toMatchObject({ action: "set_setting", undoable: false });
    expect(entry?.summary).toContain("more cards at once");
  });

  it("says when a setting applies only after a restart", async () => {
    const t = heartSetup();
    await t.say({ action: "set_setting", path: "web.port", value: 7415, reason: "the port is taken" });
    expect(t.settings.get().web.port).toBe(7415);
    expect(t.saidInChat("It applies after a restart")).toBe(true);
    expect(t.saidInChat('"needsRestart": true')).toBe(true);
  });

  it("refuses an invalid value, an unknown path and a guarded setting, and changes nothing", async () => {
    const t = heartSetup();
    const before = JSON.stringify(t.settings.get());
    await t.say({ action: "set_setting", path: "scheduler.maxAgents", value: "many", reason: "x" });
    expect(t.saidInChat('set_setting refused: scheduler.maxAgents cannot be "many"')).toBe(true);
    await t.say({ action: "set_setting", path: "scheduler.noSuchThing", value: 3, reason: "x" });
    expect(t.saidInChat("set_setting refused: scheduler.noSuchThing is not a setting")).toBe(true);
    await t.say({ action: "set_setting", path: "quality.approvalRisks", value: [], reason: "x" });
    expect(
      t.saidInChat("set_setting refused: quality.approvalRisks guards boros against its own agents"),
    ).toBe(true);
    expect(JSON.stringify(t.settings.get())).toBe(before);
    expect(t.entries()).toHaveLength(0);
  });
});

describe("heart actions in the audit trail (HEART-157)", () => {
  it("lists every heart action in the undo log and the digest with its reason, without undo", async () => {
    const t = heartSetup();
    const h = t.restarted({ doctor: async () => ({ checks: [], isolation: [], problems: 0 }) });
    h.updater.updateNow = async () => ({ outcome: "current", release: "v0.4.46", why: null });
    const from = t.settings.get().scheduler.maxAgents;
    await t.say(
      {
        action: "set_setting",
        path: "scheduler.maxAgents",
        value: from + 1,
        reason: "reason of the setting",
      },
      h,
    );
    await t.say({ action: "run_doctor", reason: "reason of the doctor" }, h);
    await t.say({ action: "update_heart", reason: "reason of the update" }, h);
    await t.say({ action: "restart_heart", reason: "reason of the restart" }, h);
    await until(() => t.restarts.length === 1);

    const reasons = {
      set_setting: "reason of the setting",
      run_doctor: "reason of the doctor",
      update_heart: "reason of the update",
      restart_heart: "reason of the restart",
    };
    const logged = h.undoLog.list("app").filter((e) => e.card === "heart");
    expect(logged.map((e) => e.action).sort()).toEqual(Object.keys(reasons).sort());
    const digest = await h.digestOf("app");
    for (const entry of logged) {
      const reason = reasons[entry.action as keyof typeof reasons];
      expect(entry.summary).toContain(reason);
      const item = digest.items.find((i) => i.ref === entry.id);
      expect(item).toMatchObject({ kind: "action", card: "heart", verbs: [] });
      expect(item?.detail).toContain(reason);
      await expect(h.undo(entry.id)).rejects.toThrow("cannot be undone");
    }
  });
});
