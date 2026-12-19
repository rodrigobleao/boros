import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_ANALYSIS_TYPES, Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { brain, newCard, setup, stopHeart, until } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";
import { reviewBacklog } from "./backlog";
import { ANALYSIS_CADENCE_HOURS, runScheduledAnalyses } from "./schedule";

afterEach(stopHeart);

const isAnalysis = (opts: StartOptions) => opts.instructions.includes("You are a boros analysis session");
const reportOf = (type: string, findings: unknown[]) =>
  `Done.\n\`\`\`boros-analysis\n${JSON.stringify({ type, summary: "Checked.", findings })}\n\`\`\``;
const typeOf = (instructions: string): string =>
  BUILTIN_ANALYSIS_TYPES.find((type) => {
    const heading = readFileSync(join(brain, "analyses", `${type}.md`), "utf8").split("\n")[0] ?? "";
    return instructions.includes(heading);
  }) ?? "";

function harness(report: (type: string) => string) {
  let clock = new Date("2026-12-19T00:00:00Z");
  const instructions: string[] = [];
  const t = setup(
    {
      respond: (opts) => {
        if (!isAnalysis(opts)) return "ok";
        instructions.push(opts.instructions);
        return report(typeOf(opts.instructions));
      },
    },
    undefined,
    { now: () => clock },
  );
  t.settings.update({
    routing: { matrix: { operator: t.settings.get().routing.matrix.head } },
    incidents: { operator: { enabled: true } },
  });
  const project = t.heart.projects.get("app");
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  return { ...t, project, instructions, advance };
}

describe("the operator's schedule of analyses", () => {
  it("starts an analysis of each built-in type from the schedule and applies its proposals at once", async () => {
    const proposal = { action: "cancel_card", card: "APP-1", reason: "a duplicate" };
    const finding = {
      title: "Duplicate",
      detail: "APP-1 repeats work",
      severity: "medium",
      evidence: [{ source: "inspector", ref: "inspect_cards", quote: "APP-1 backlog" }],
      proposals: [proposal],
    };
    const t = harness((type) => reportOf(type, type === "backlog" ? [finding] : []));
    t.backend.cards.set(
      "app/APP-1",
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        status: "backlog",
        backlog: "near-term",
        writeScope: [],
        acceptance: [],
        createdAt: "2026-01-01T00:00:00Z",
      }),
    );
    const started: string[] = [];
    for (let i = 0; i < BUILTIN_ANALYSIS_TYPES.length; i++) {
      started.push(...runScheduledAnalyses(t.heart, [t.project]));
      await t.heart.idle();
    }
    expect(started.sort()).toEqual([...BUILTIN_ANALYSIS_TYPES].map((type) => `app/${type}`).sort());
    await until(() => t.backend.cards.get("app/APP-1")?.status === "cancelled");
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["cancel_card"]);
    // Nothing is due again before its cadence has passed, and each type is due again after it.
    expect(runScheduledAnalyses(t.heart, [t.project])).toEqual([]);
    t.advance(ANALYSIS_CADENCE_HOURS.backlog * 3_600_000);
    expect(runScheduledAnalyses(t.heart, [t.project]).length).toBe(1);
  });

  it("starts nothing while the operator is off", () => {
    const t = harness(() => "");
    t.settings.update({ incidents: { operator: { enabled: false } } });
    expect(runScheduledAnalyses(t.heart, [t.project])).toEqual([]);
  });
});

describe("the backlog review", () => {
  it("gives the backlog analysis and the grooming review one checklist file", async () => {
    const t = harness((type) => reportOf(type, []));
    const asked = t.heart.startAnalysis("app", "backlog");
    const groomed = reviewBacklog(t.heart, "app");
    await t.heart.idle();
    expect(t.heart.sessions.get(groomed.id)?.title).toBe(t.heart.sessions.get(asked.id)?.title);
    const checklist = readFileSync(join(brain, "analyses", "backlog.md"), "utf8").trim();
    expect(t.instructions).toHaveLength(2);
    for (const text of t.instructions) expect(text).toContain(checklist);
    expect(t.heart.sessions.chatMode(groomed.id)).toBe("autonomous");
  });
});
