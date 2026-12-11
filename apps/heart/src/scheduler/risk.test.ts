import { join } from "node:path";
import type { Card, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../settings/store";
import { effectiveRisk } from "./risk";

const brain = join(import.meta.dirname, "../../../../brain");
const defaults = new SettingsStore({
  defaultsFile: join(brain, "defaults.yaml"),
  userFile: "/nonexistent/settings.yaml",
  changelogFile: "/nonexistent/changelog.jsonl",
}).defaults();

function card(id: string, writeScope: string[]): Card {
  return {
    id,
    title: id,
    project: "boros",
    repo: "boros",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope,
    tokenBudget: 100_000,
    acceptance: ["works"],
    createdAt: "2026-12-11T00:00:00Z",
  };
}

const withProjects = (projects: Record<string, string[]>): Pick<Settings, "scope"> => ({
  scope: { ...defaults.scope, projects },
});

describe("effectiveRisk", () => {
  it("raises boros cards touching sensitive areas to high", () => {
    const c = card("E-1", ["apps/heart/src/scheduler/**"]);
    expect(effectiveRisk(c, "boros", defaults)).toBe("high");
    expect(effectiveRisk(c, "app", defaults)).toBe("low");
  });

  it("keeps every prey card high risk, whatever the settings say", () => {
    expect(effectiveRisk(card("E-4", ["guidelines/**"]), "boros-prey", defaults)).toBe("high");
    expect(effectiveRisk(card("E-5", ["guidelines/**"]), "boros-prey", withProjects({}))).toBe("high");
  });

  it("treats a broad scope that contains a sensitive area as high", () => {
    expect(effectiveRisk(card("E-2", ["brain/**"]), "boros", defaults)).toBe("high");
    expect(effectiveRisk(card("E-3", ["apps/ui/**"]), "boros", defaults)).toBe("low");
  });

  it("counts the paths the settings list adds (update, safety, scope widening) as high", () => {
    expect(effectiveRisk(card("E-6", ["apps/heart/src/update/updater.ts"]), "boros", defaults)).toBe("high");
    expect(effectiveRisk(card("E-7", ["apps/heart/src/safety/**"]), "boros", defaults)).toBe("high");
    expect(effectiveRisk(card("E-8", ["apps/heart/src/pipeline/scope-widening.ts"]), "boros", defaults)).toBe(
      "high",
    );
  });

  it("leaves a file next to a sensitive pattern at the card's own risk", () => {
    expect(effectiveRisk(card("E-9", ["apps/heart/src/pipeline/adopt.ts"]), "boros", defaults)).toBe("low");
    expect(effectiveRisk(card("E-10", ["apps/heart/src/scheduler-notes.md"]), "boros", defaults)).toBe("low");
  });

  it("ignores the generic protected list of manifests and lockfiles", () => {
    expect(effectiveRisk(card("E-11", ["apps/heart/package.json"]), "boros", defaults)).toBe("low");
  });

  it("follows the project's list in the settings", () => {
    const c = card("E-12", ["apps/ui/src/routes/settings.tsx"]);
    expect(effectiveRisk(c, "boros", defaults)).toBe("low");
    expect(effectiveRisk(c, "boros", withProjects({ boros: ["apps/ui/src/routes/**"] }))).toBe("high");
    expect(effectiveRisk(c, "app", withProjects({ app: ["apps/ui/src/routes/settings.tsx"] }))).toBe("high");
    const scheduler = card("E-13", ["apps/heart/src/scheduler/**"]);
    expect(effectiveRisk(scheduler, "boros", withProjects({}))).toBe("low");
  });
});
