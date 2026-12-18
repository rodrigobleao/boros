import { BOROS_SLUG, Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { sloText } from "../digest/digest";
import { computeSlos, type ReadyWait, type SloReport, type SloThresholds } from "../slo/slo";
import { budgetPolicy, ErrorBudget } from "./budget-policy";

afterEach(stopHeart);

const NOW = Date.parse("2026-12-18T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const T: SloThresholds = {
  windowDays: 7,
  shortWindowHours: 24,
  shortWindowMinOutcomes: 10,
  burnFeatureSlots: 1,
  decisions: { target: 1 },
  release: { target: 0.99, maxLagMinutes: 60 },
  board: { target: 0.99, maxStaleSeconds: 180 },
  ready: { target: 0.95, maxWaitMinutes: 2 },
  blocked: { target: 0.95, remedyMinutes: 15 },
};

/** A Ready wait that ended at `endedAt`, late (10 minutes) or not (1 minute). */
function wait(n: number, endedAt: number, late: boolean): ReadyWait {
  return { project: "boros", card: `boros#${n}`, readyAt: endedAt - (late ? 10 : 1) * MIN, endedAt };
}

/**
 * A real SLO report where the `ready` SLO is burned over its 7 days: 20 waits three days ago, 5 of them late. Over the
 * last 24 h, 12 waits on time, plus `lateToday` late ones (the first an hour ago).
 */
function sloReport(lateToday: number): SloReport {
  const waits = [
    ...Array.from({ length: 20 }, (_, i) => wait(i, NOW - 3 * DAY + i * MIN, i < 5)),
    ...Array.from({ length: 12 }, (_, i) => wait(100 + i, NOW - 20 * HOUR + i * MIN, false)),
    ...Array.from({ length: lateToday }, (_, i) => wait(200 + i, NOW - HOUR + i * MIN, true)),
  ];
  return computeSlos(
    {
      now: NOW,
      decisions: [],
      release: { releases: [], starts: [], busy: [] },
      board: { samples: [], offline: [] },
      ready: { waits, excused: [] },
      blocked: [],
    },
    T,
  );
}

/**
 * A heart whose error budget reads `slos` (as the boros project's would), with a Ready feature and a Ready fix of their
 * own write scopes. `fangs` lists the cards whose fang ran; each ends its card blocked.
 */
async function heartWith(slos: SloReport) {
  const fangs: string[] = [];
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level !== "executor") return "ok";
        const id = ["APP-1", "APP-2"].find((c) => opts.cwd?.endsWith(c));
        if (id) fangs.push(id);
        return report("blocked", { summary: "stop here" });
      },
    },
    undefined,
    { now: () => new Date(NOW) },
  );
  const budget = new ErrorBudget({ now: () => new Date(NOW), report: async () => slos });
  Object.assign(t.heart, { errorBudget: budget });
  budget.current();
  await budget.settled();
  // The SLOs measure boros itself: the test project takes the boros project's policy.
  t.heart.budgetOf = () => budgetPolicy(BOROS_SLUG, t.heart.errorBudget.current());
  const project = t.heart.projects.get("app");
  for (const [id, type] of [
    ["APP-1", "feat"],
    ["APP-2", "fix"],
  ] as const)
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, { title: `Card ${id}`, writeScope: [`src/${id}/**`] }),
        type,
        project: "app",
        status: "ready",
        createdAt: id === "APP-1" ? "2026-12-01T00:00:00Z" : "2026-12-02T00:00:00Z",
      }),
    );
  const card = async (id: string): Promise<Card> => {
    const found = (await t.heart.cards(project)).find((c) => c.id === id);
    if (!found) throw new Error(`${id} is missing`);
    return found;
  };
  return { ...t, project, card, fangs };
}

describe("multi-window error budget burn (boros#1375)", () => {
  it("starts Ready features when the SLO is burned over 7 days but under target over the last 24 h, and the digest says it is recovering", async () => {
    const slos = sloReport(0);
    expect(slos.burned).toBe(true);
    const t = await heartWith(slos);
    expect(t.heart.budgetOf("app")).toBeUndefined();
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toBeNull();
    // The feature is older and comes first, as without a burned budget.
    expect(t.heart.pick(await t.heart.cards(t.project), () => true)?.id).toBe("APP-1");
    const text = sloText((await t.heart.sloReport()) ?? slos);
    expect(text[0]).toBe("SLOs (7-day window): error budget burned, recovering, features start:");
    expect(text.join("\n")).toMatch(
      /ready .* — BURNED, recovering: under target over the last 24 h \(0\/12 bad\)/,
    );
  });

  it("makes features yield and puts fixes first when the SLO is burned over both windows", async () => {
    const t = await heartWith(sloReport(3));
    // One free slot: the fix takes it.
    t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.economy.setEat("app", "eating", null);
    expect(t.heart.budgetOf("app")?.burned).toEqual(["ready"]);
    const cards = await t.heart.cards(t.project);
    expect(t.heart.pick(cards, () => true)?.id).toBe("APP-2");
    // The fix could start: the feature yields its slot to it.
    expect(
      t.heart.pick(
        cards,
        () => true,
        (c) => c.id === "APP-1",
      ),
    ).toBeUndefined();
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toMatch(/^error budget burned \(SLO ready/);
  });

  it("names the window holding the features and since when in cardHold, inspect_scheduler and the digest", async () => {
    const t = await heartWith(sloReport(3));
    // One free slot: the fix takes it.
    t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.economy.setEat("app", "eating", null);
    const since = new Date(NOW - HOUR).toISOString();
    const why = `error budget burned (SLO ready: burned over 7 days, burning over the last 24 h since ${since}): features yield to fixes`;
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toBe(why);
    const tool = t.heart.inspectorTools("app").find((x) => x.name === "inspect_scheduler");
    expect((await tool?.handler({})) ?? "").toContain(why);
    const text = sloText((await t.heart.sloReport()) ?? sloReport(3)).join("\n");
    expect(text).toContain("SLOs (7-day window): error budget burned, features yield to fixes:");
    expect(text).toContain(`— BURNED, burning over the last 24 h since ${since}: features yield to fixes`);
  });

  it("still starts a feature the user bites by name while the SLO is burned over both windows", async () => {
    const t = await heartWith(sloReport(3));
    expect((await t.heart.bite("app", "APP-1")).outcome).toBe("started");
    await until(() => t.fangs.includes("APP-1"));
    await until(() => t.heart.cachedCard("app", "APP-1")?.status === "blocked");
    await t.heart.idle();
  });
});

/**
 * A heart whose error budget reads `slos` with Ready features of their own write scopes and, with `fix`, a Ready fix.
 * Every fang hangs until the heart stops, so a started card keeps running; `fangs` lists the cards whose fang started.
 */
async function burningHeart(slos: SloReport, ids: Array<[string, "feat" | "fix"]>) {
  const fangs: string[] = [];
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level !== "executor") return "ok";
        const id = ids.map(([c]) => c).find((c) => opts.cwd?.endsWith(c));
        if (id && !fangs.includes(id)) fangs.push(id);
        return report("done", { summary: "done" });
      },
      hang: (opts) => opts.level === "executor",
    },
    undefined,
    { now: () => new Date(NOW) },
  );
  const budget = new ErrorBudget({ now: () => new Date(NOW), report: async () => slos });
  Object.assign(t.heart, { errorBudget: budget });
  budget.current();
  await budget.settled();
  t.heart.budgetOf = () => budgetPolicy(BOROS_SLUG, t.heart.errorBudget.current());
  const project = t.heart.projects.get("app");
  for (const [i, [id, type]] of ids.entries())
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, { title: `Burning card ${id}`, writeScope: [`src/${id}/**`] }),
        type,
        project: "app",
        status: "ready",
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
      }),
    );
  const card = async (id: string): Promise<Card> => {
    const found = (await t.heart.cards(project)).find((c) => c.id === id);
    if (!found) throw new Error(`${id} is missing`);
    return found;
  };
  const inspect = async (): Promise<string> =>
    (await t.heart
      .inspectorTools("app")
      .find((x) => x.name === "inspect_scheduler")
      ?.handler({})) ?? "";
  return { ...t, project, card, fangs, inspect };
}

describe("features yield to fixes while the error budget burns (boros#1399)", () => {
  it("starts one feature when only features are Ready, keeps the eat on, and holds the next until it ends", async () => {
    const t = await burningHeart(sloReport(3), [
      ["APP-3", "feat"],
      ["APP-4", "feat"],
    ]);
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    expect(t.heart.running.has("app/APP-3")).toBe(true);
    expect(t.heart.running.has("app/APP-4")).toBe(false);
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-4")).toBe(false);
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    const why = "one feature at a time while the error budget burns";
    expect(t.heart.cardHold("app", await t.card("APP-4"))).toBe(why);
    expect(await t.inspect()).toContain(why);
  });

  it("starts the fix in the free slot while the feature yields, and counts it in the digest and inspect_scheduler", async () => {
    const t = await burningHeart(sloReport(3), [
      ["APP-1", "feat"],
      ["APP-2", "fix"],
    ]);
    t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-2")).toBe(true);
    expect(t.heart.running.has("app/APP-1")).toBe(false);
    const counts = "1 feature(s) yielded to fixes, 0 ran under the limit of 1 (slo.burnFeatureSlots)";
    const digest = await t.heart.digest.view("app");
    expect(digest.items.map((i) => i.detail).join("\n")).toContain(counts);
    expect(await t.inspect()).toContain(
      "- error budget burned, features yield to fixes: 1 yielded to fixes, 0 ran under the limit of 1",
    );
  });

  it("counts a feature that ran under the limit in the digest and inspect_scheduler", async () => {
    const t = await burningHeart(sloReport(3), [["APP-5", "feat"]]);
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-5")).toBe(true);
    const digest = await t.heart.digest.view("app");
    expect(digest.items.map((i) => i.detail).join("\n")).toContain(
      "0 feature(s) yielded to fixes, 1 ran under the limit of 1 (slo.burnFeatureSlots)",
    );
    expect(await t.inspect()).toContain("0 yielded to fixes, 1 ran under the limit of 1");
  });

  it("starts a bitten feature beside the running one, without counting it against slo.burnFeatureSlots", async () => {
    const t = await burningHeart(sloReport(3), [
      ["APP-6", "feat"],
      ["APP-7", "feat"],
    ]);
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-6")).toBe(true);
    expect((await t.heart.bite("app", "APP-7")).outcome).toBe("started");
    expect(t.heart.running.has("app/APP-7")).toBe(true);
  });
});
