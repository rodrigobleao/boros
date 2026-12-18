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

  it("holds features and puts fixes first when the SLO is burned over both windows", async () => {
    const t = await heartWith(sloReport(3));
    expect(t.heart.budgetOf("app")?.burned).toEqual(["ready"]);
    const cards = await t.heart.cards(t.project);
    expect(t.heart.pick(cards, () => true)?.id).toBe("APP-2");
    expect(t.heart.pick(cards, (c) => c.id === "APP-1")).toBeUndefined();
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toMatch(/^error budget burned \(SLO ready/);
  });

  it("names the window holding the features and since when in cardHold, inspect_scheduler and the digest", async () => {
    const t = await heartWith(sloReport(3));
    const since = new Date(NOW - HOUR).toISOString();
    const why = `error budget burned (SLO ready: burned over 7 days, burning over the last 24 h since ${since}): fix cards go first and features wait until it recovers`;
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toBe(why);
    const tool = t.heart.inspectorTools("app").find((x) => x.name === "inspect_scheduler");
    expect((await tool?.handler({})) ?? "").toContain(why);
    const text = sloText((await t.heart.sloReport()) ?? sloReport(3)).join("\n");
    expect(text).toContain("SLOs (7-day window): error budget burned, features wait:");
    expect(text).toContain(`— BURNED, burning over the last 24 h since ${since}: holds features`);
  });

  it("still starts a feature the user bites by name while the SLO is burned over both windows", async () => {
    const t = await heartWith(sloReport(3));
    expect((await t.heart.bite("app", "APP-1")).outcome).toBe("started");
    await until(() => t.fangs.includes("APP-1"));
    await until(() => t.heart.cachedCard("app", "APP-1")?.status === "blocked");
    await t.heart.idle();
  });
});
