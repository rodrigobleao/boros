import { join } from "node:path";
import type { Card, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../settings/store";
import { cardStep, effectiveRisk, irreversibleKind, irreversibleReason } from "./risk";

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

describe("irreversibleKind", () => {
  const ask = (text: string[], files: string[] = ["apps/heart/src/x.ts"]) =>
    irreversibleKind({ files, text });

  it("names a change to brain/constitution.md as a constitution step", () => {
    expect(irreversibleKind(cardStep(card("boros#1", ["brain/constitution.md"])))).toBe("constitution");
    expect(irreversibleKind(cardStep(card("boros#2", ["brain/**"])))).toBe("constitution");
  });

  it("reads the constitution step from the files a card changed when they are known", () => {
    const wide = card("boros#3", ["brain/**"]);
    expect(irreversibleKind(cardStep(wide, ["brain/head.md"]))).toBeNull();
    expect(irreversibleKind(cardStep(wide, ["brain/constitution.md"]))).toBe("constitution");
  });

  it("names a data deletion, spending money and publishing outside", () => {
    expect(ask(["Delete the archived user data older than a year"])).toBe("data-deletion");
    expect(ask(["Ship a destructive migration of the cards table"])).toBe("data-deletion");
    expect(ask(["Buy a plan of the hosted CI for the project"])).toBe("spending");
    expect(ask(["Pay $20 for the domain"])).toBe("spending");
    expect(ask(["Run npm publish for the shared package"])).toBe("publishing");
    expect(ask(["Publish the release to the registry"])).toBe("publishing");
  });

  it("finds nothing irreversible in any other step, whatever its words around the rule", () => {
    expect(ask(["Add a retry to the merge queue"])).toBeNull();
    expect(ask(["Never publish the package from a card", "Works without deleting any data"])).toBeNull();
    expect(
      ask([
        "Given a card or action whose step is irreversible (a brain/constitution.md change, a data deletion, spending money, publishing outside), then it waits",
      ]),
    ).toBeNull();
    expect(ask(["Delete the worktree after the merge"])).toBeNull();
    expect(ask(["Database migration drops column"])).toBeNull();
  });

  it("distinguishes an instruction from documenting, preventing or simulating it", () => {
    expect(ask(["Document how to publish a package to npm"])).toBeNull();
    expect(ask(["Test the delete account button"])).toBeNull();
    expect(ask(["Run npm publish --dry-run"])).toBeNull();
    expect(ask(["Publish the package locally"])).toBeNull();
    expect(ask(["Publish outside the project"])).toBe("publishing");
    expect(ask(["Delete the user record without a backup"])).toBe("data-deletion");
    expect(ask(["Spend $5 and do not renew"])).toBe("spending");
    expect(ask(["The deployment publishes the package to npm"])).toBe("publishing");
  });

  it("says which kind the wait is for", () => {
    expect(irreversibleReason("constitution")).toContain("brain/constitution.md");
    expect(irreversibleReason("data-deletion")).toBe("it deletes data");
    expect(irreversibleReason("spending")).toBe("it spends money");
    expect(irreversibleReason("publishing")).toBe("it publishes outside the project");
  });
});
