import { join } from "node:path";
import { Card, type Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { SettingsStore } from "../settings/store";
import { concurrencyRules } from "./concurrency";
import {
  explicitEntries,
  type ImpliedContext,
  impliedEntries,
  impliedRules,
  ownChangelogFragment,
  resolveScopeIds,
  withImpliedScope,
} from "./implied-scope";
import { cardOverCap, refuseOverCap } from "./scope-cap";
import { frozenContracts, holder, planBatch, scopesOf } from "./select";

const brain = join(import.meta.dirname, "../../../../brain");

/** The scheduler settings brain/defaults.yaml gives. */
function defaults(): Settings["scheduler"] {
  const dir = tempDir("implied");
  return new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  }).get().scheduler;
}

/** Files the boros repository already has, for the rules that look at new modules. */
const TRACKED = [
  "apps/heart/src/heart.ts",
  "apps/heart/src/heart/support.ts",
  "apps/heart/src/heart/actions.ts",
  "apps/heart/src/pipeline/runner.ts",
  "apps/heart/src/pipeline/runner/run.ts",
  "apps/heart/src/db/migrations.ts",
];
const ctx = (card = "FIX-9"): ImpliedContext => ({ card, repo: "boros", files: () => TRACKED });

describe("implied write scope from the default rules", () => {
  const rules = impliedRules(defaults());
  const implied = (scope: string[], card?: string) => impliedEntries(scope, rules, ctx(card));

  it("gives a card that touches brain/ its changelog fragment", () => {
    expect(implied(["brain/head.md"], "FIX-9")).toEqual(["brain/changelog.d/FIX-9.md"]);
    expect(implied(["brain/changelog.d/FIX-9.md"])).toEqual([]);
    expect(implied(["brain/**"])).toEqual([]);
  });

  it("gives a migration glob the migrations registry", () => {
    expect(implied(["apps/heart/src/db/migrations/*-events.ts"])).toEqual([
      "apps/heart/src/db/migrations.ts",
    ]);
  });

  it("gives an ADR path any free number for its name", () => {
    expect(implied(["docs/adr/0080-implied-scope.md"])).toEqual(["docs/adr/*-implied-scope.md"]);
  });

  it("gives a source file its sibling test, and a test file nothing", () => {
    expect(implied(["packages/shared/src/settings.ts"])).toEqual(["packages/shared/src/settings.test.ts"]);
    expect(implied(["apps/ui/src/lib/x.tsx"])).toEqual(["apps/ui/src/lib/x.test.tsx"]);
    expect(implied(["apps/heart/src/scope.test.ts"])).toEqual([]);
    expect(implied(["src/a.ts", "src/a.test.ts"])).toEqual([]);
  });

  it("gives a new heart or runner module its wiring files, and an existing one none", () => {
    expect(implied(["apps/heart/src/heart/fresh.ts"])).toEqual([
      "apps/heart/src/heart/fresh.test.ts",
      "apps/heart/src/heart.ts",
      "apps/heart/src/heart/support.ts",
    ]);
    expect(implied(["apps/heart/src/pipeline/runner/fresh.ts"])).toEqual([
      "apps/heart/src/pipeline/runner/fresh.test.ts",
      "apps/heart/src/pipeline/runner.ts",
    ]);
    expect(implied(["apps/heart/src/heart/actions.ts"])).toEqual(["apps/heart/src/heart/actions.test.ts"]);
    expect(implied(["apps/heart/src/pipeline/runner/run.ts"])).toEqual([
      "apps/heart/src/pipeline/runner/run.test.ts",
    ]);
    expect(implied(["apps/heart/src/scheduler/fresh.ts"])).toEqual([
      "apps/heart/src/scheduler/fresh.test.ts",
    ]);
  });

  it("keeps a repository prefix on what an entry implies", () => {
    expect(implied(["web:src/a.ts"])).toEqual(["web:src/a.test.ts"]);
  });

  it("appends implied entries once, after the planner's", () => {
    expect(withImpliedScope(["brain/head.md", "brain/skills/x.md"], rules, ctx("FIX-9"))).toEqual([
      "brain/head.md",
      "brain/skills/x.md",
      "brain/changelog.d/FIX-9.md",
    ]);
  });

  it("replaces id placeholders in a write scope", () => {
    expect(
      resolveScopeIds(["brain/changelog.d/FIX-?1.md", "src/a.ts"], new Map([["FIX-?1", "FIX-12"]])),
    ).toEqual(["brain/changelog.d/FIX-12.md", "src/a.ts"]);
  });
});

describe("implied entries and the scheduler", () => {
  const s = defaults();
  const rules = impliedRules(s);

  it("never counts implied entries toward scheduler.scopeCap", () => {
    const files = Array.from({ length: 3 }, (_, i) => `apps/heart/src/heart/new${i}.ts`);
    const scope = withImpliedScope(files, rules, ctx());
    expect(scope).toHaveLength(8);
    expect(explicitEntries(scope, rules, ctx())).toEqual(files);
    const countable = (card: { id: string; writeScope: readonly string[] }) =>
      explicitEntries(card.writeScope, rules, ctx(card.id));
    const card = { id: "FIX-9", writeScope: scope };
    expect(cardOverCap(card, 3)).toBe(true);
    expect(cardOverCap(card, 3, undefined, countable)).toBe(false);
    expect(refuseOverCap([card], 3, undefined, countable)).toBeNull();
    expect(refuseOverCap([card], 2, undefined, countable)).toContain("has 3 entries");
  });

  it("does not make cards that only share implied files wait on each other", () => {
    const cards = ["one", "two", "three"].map((name, i) =>
      Card.parse({
        id: `FIX-${i + 1}`,
        title: `Add the ${name} module`,
        project: "boros",
        repo: "boros",
        type: "fix",
        risk: "low",
        status: "ready",
        version: "v1",
        writeScope: withImpliedScope(
          [`brain/protocols/${name}.md`, `apps/heart/src/heart/${name}.ts`],
          rules,
          ctx(`FIX-${i + 1}`),
        ),
        acceptance: ["works"],
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        references: [],
        tokenBudget: 100_000,
        createdAt: "2026-12-12T00:00:00Z",
      }),
    );
    expect(cards[0]?.writeScope).toContain("apps/heart/src/heart.ts");
    // The tightest shared-file limit the conflict feedback may set: any overlap outside mergeable files waits.
    const r = concurrencyRules(s, 1, new Map([["boros", TRACKED]]));
    const plan = planBatch({ cards, frozenContracts: frozenContracts(cards), leased: [], rules: r }, 6);
    expect(plan.waiting.size).toBe(0);
    expect(plan.picked.map((c) => c.id)).toEqual(["FIX-1", "FIX-2", "FIX-3"]);
    // A running card's implied files hold nothing back either.
    const running = cards[0] ? [holder("FIX-1", scopesOf(cards[0]), cards[0])] : [];
    const rest = cards.slice(1);
    const next = planBatch(
      { cards: rest, frozenContracts: frozenContracts(rest), leased: running, rules: r },
      6,
    );
    expect(next.waiting.size).toBe(0);
  });
});

describe("a card's own changelog fragment (boros#1452)", () => {
  it("is named after the card's id with its '#' written as '-'", () => {
    expect(ownChangelogFragment("boros#1452")).toBe("brain/changelog.d/boros-1452.md");
    expect(ownChangelogFragment("HEART-64")).toBe("brain/changelog.d/HEART-64.md");
  });
});
