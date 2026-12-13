import type { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { concurrencyRules, type Holder } from "../scheduler/concurrency";
import { frozenContracts, holder, planBatch, scopesOf } from "../scheduler/select";
// Imported statically, without the heart, so its removal of the file's temporary folders is registered in time.
import "../../test/temp";
// Erased at run time: only the type, so it never loads the fixture before the dynamic import below.
import type { HeartRegistryFixture } from "./registry.fixture";

// The fixture must register before the heart class is built: every import of the heart in this file is dynamic,
// after the fixture's.
const loaded = (async () => {
  const fixture = await import("./registry.fixture");
  const setupModule = await import("../../test/heart-setup");
  const registry = await import("./registry");
  return { ...fixture, ...setupModule, ...registry };
})();

afterEach(async () => (await loaded).stopHeart());

describe("heart modules register themselves (HEART-176)", () => {
  it("adds a fixture module's methods and init to the heart without a line in heart.ts", async () => {
    const { setup } = await loaded;
    const t = setup({ respond: () => "ok" });
    const heart = t.heart as typeof t.heart & HeartRegistryFixture;
    expect(heart.registryFixtureProjects()).toEqual(["app"]);
    expect(heart.registryFixtureInits()).toBe(1);
  });

  it("keeps a module's per-heart state apart for each heart", async () => {
    const { perHeart, setup, stopHeart } = await loaded;
    const counter = perHeart(() => ({ n: 0 }));
    const a = setup({ respond: () => "ok" }).heart;
    stopHeart();
    const b = setup({ respond: () => "ok" }).heart;
    counter(a).n++;
    counter(a).n++;
    expect([counter(a).n, counter(b).n]).toEqual([2, 0]);
  });

  it("refuses a module registered after the heart was built", async () => {
    const { registerHeartModule } = await loaded;
    class HeartTooLate {}
    expect(() => registerHeartModule(HeartTooLate)).toThrow(/registered after the heart was built/);
  });

  it("refuses two modules that define the same method", async () => {
    const { mixins } = await import("./mixins");
    class A {
      same(): void {}
    }
    class B {
      same(): void {}
    }
    expect(() => mixins(A, B)).toThrow(/B\.same is already defined by A/);
  });
});

describe("cards that add heart modules (HEART-176)", () => {
  let n = 0;
  /** A card that adds the heart module `name`, as a plan names it: its file, its test and its registry line. */
  const adding = (id: string, name: string): Card => ({
    id,
    title: `Add the ${name} heart module`,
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
    writeScope: [
      `apps/heart/src/heart/${name}.ts`,
      `apps/heart/src/heart/${name}.test.ts`,
      "apps/heart/src/heart/registry-modules.ts",
    ],
    tokenBudget: 300000,
    acceptance: [
      `\`Heart${name}\` is registered with \`registerHeartModule\` and listed in \`HeartMethods\``,
    ],
    createdAt: `2026-12-01T00:${String(++n).padStart(2, "0")}:00Z`,
  });
  /** Rules where no file may be shared at all, with no mergeable path from the settings. */
  const strict = concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, 1, new Map([["boros", []]]));
  const running = (c: Card): Holder => holder(c.id, scopesOf(c), { ...c, status: "in_progress" });
  const plan = (cards: Card[], leased: Holder[]) =>
    planBatch(
      { cards, frozenContracts: frozenContracts(cards), leased, rules: strict, waited: new Map() },
      6,
    );

  it("runs two cards that add different modules at once, even when no file may be shared", () => {
    const a = adding("A-1", "Alpha");
    const b = adding("B-1", "Beta");
    expect(plan([a, b], []).picked.map((c) => c.id)).toEqual(["A-1", "B-1"]);
    const beside = plan([b], [running(a)]);
    expect(beside.waiting.get("B-1")).toBeUndefined();
    expect(beside.picked.map((c) => c.id)).toEqual(["B-1"]);
  });

  it("still makes two cards that write the same module wait", () => {
    const a = adding("A-1", "Alpha");
    const b = { ...adding("B-1", "Alpha"), title: "Change the Alpha heart module" };
    expect(plan([b], [running(a)]).picked).toEqual([]);
  });
});
