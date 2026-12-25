import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema, type Route, secondReaderOf } from "../index.ts";
import { MODELS, policy, RUNTIMES, route } from "../testing/arbitraries.ts";

const opus = { runtime: "claude", model: "opus", effort: "high" } as const;
const sonnet = { runtime: "claude", model: "sonnet" } as const;
const codex = { runtime: "codex", variant: "fast" } as const;
const haiku = { runtime: "claude", model: "haiku" } as const;

const issuesOf = (raw: unknown) => PolicySchema.safeParse(raw).error?.issues;

const REFUSED_FOR_WANT_OF_ANOTHER_ROUTE = [
  expect.objectContaining({
    path: ["secondReading", "route"],
    message:
      "Every route of this policy is the same one, and a change is never read again by the route that reviewed it: name another route in `secondReading.route`.",
  }),
];

const EVERY_ROUTE_THE_SAME = {
  implement: { ...opus, whileHeld: opus },
  plan: { ...opus, whileHeld: opus },
  review: { ...opus, whileHeld: opus },
  rescue: { ...opus, whileHeld: opus },
  propose: { ...opus, whileHeld: opus },
  diagnose: { ...opus, whileHeld: opus },
  compete: [{ ...opus, whileHeld: opus }, opus],
};

describe("the section of the policy for second readings", () => {
  it("names no tier and no route when it is left out, or left empty", () => {
    const routes = { implement: opus };
    expect(PolicySchema.parse({ routes }).secondReading).toStrictEqual({ tiers: [] });
    expect(PolicySchema.parse({ routes, secondReading: {} }).secondReading).toStrictEqual({ tiers: [] });
  });

  it("takes every tier there is, and a plain route", () => {
    const secondReading = { tiers: ["T0", "T1", "T2", "T3"], route: codex };
    expect(PolicySchema.parse({ routes: { implement: opus }, secondReading }).secondReading).toStrictEqual(
      secondReading,
    );
  });

  it.each([
    ["a tier that does not exist", { tiers: ["T4"] }],
    ["more tiers than there are", { tiers: ["T0", "T1", "T2", "T3", "T3"] }],
    ["a route to use while its own is held", { route: { ...codex, whileHeld: sonnet } }],
    ["a key that it does not have", { tier: "T3" }],
  ])("refuses %s", (_what, secondReading) => {
    const routes = { implement: opus, review: sonnet };
    expect(PolicySchema.safeParse({ routes, secondReading }).success).toBe(false);
  });
});

describe("a policy that names a tier to read again while all its routes are the same one", () => {
  it("is refused, and told to name another route for the second reading", () => {
    const secondReading = { tiers: ["T3"] };
    expect(issuesOf({ routes: { implement: opus }, secondReading })).toEqual(
      REFUSED_FOR_WANT_OF_ANOTHER_ROUTE,
    );
    expect(issuesOf({ routes: EVERY_ROUTE_THE_SAME, secondReading })).toEqual(
      REFUSED_FOR_WANT_OF_ANOTHER_ROUTE,
    );
  });

  it("is refused too when the route that it names for the second reading is that same one", () => {
    expect(issuesOf({ routes: EVERY_ROUTE_THE_SAME, secondReading: { tiers: ["T3"], route: opus } })).toEqual(
      REFUSED_FOR_WANT_OF_ANOTHER_ROUTE,
    );
  });

  it("is refused or taken for the routes that it has, when it leaves one of the others undefined", () => {
    const secondReading = { tiers: ["T3"] };
    const alone = { implement: opus, rescue: undefined };
    expect(issuesOf({ routes: alone, secondReading })).toEqual(REFUSED_FOR_WANT_OF_ANOTHER_ROUTE);
    expect(issuesOf({ routes: { ...alone, review: sonnet }, secondReading })).toBeUndefined();
  });

  it("is taken once it names another route for the second reading, or no tier", () => {
    const routes = EVERY_ROUTE_THE_SAME;
    expect(issuesOf({ routes, secondReading: { tiers: ["T3"], route: codex } })).toBeUndefined();
    expect(issuesOf({ routes, secondReading: { tiers: [] } })).toBeUndefined();
    expect(issuesOf({ routes })).toBeUndefined();
  });

  it.each([
    ["implement", { implement: { ...opus, whileHeld: sonnet } }],
    ["plan", { plan: sonnet }],
    ["plan, while held", { plan: { ...opus, whileHeld: sonnet } }],
    ["review", { review: sonnet }],
    ["review, while held", { review: { ...opus, whileHeld: sonnet } }],
    ["rescue", { rescue: sonnet }],
    ["rescue, while held", { rescue: { ...opus, whileHeld: sonnet } }],
    ["propose", { propose: sonnet }],
    ["propose, while held", { propose: { ...opus, whileHeld: sonnet } }],
    ["diagnose", { diagnose: sonnet }],
    ["diagnose, while held", { diagnose: { ...opus, whileHeld: sonnet } }],
    ["compete", { compete: [opus, sonnet] }],
    ["compete, while held", { compete: [{ ...opus, whileHeld: sonnet }] }],
  ])("is taken when one route alone is another: %s", (_name, another) => {
    const routes = { ...EVERY_ROUTE_THE_SAME, ...another };
    expect(issuesOf({ routes, secondReading: { tiers: ["T3"] } })).toBeUndefined();
  });

  it.each([
    ["runtime", { ...opus, runtime: "codex" }],
    ["model", { ...opus, model: "sonnet" }],
    ["effort", { ...opus, effort: "low" }],
    ["variant", { ...opus, variant: "fast" }],
  ])("is taken when two routes differ in their %s alone", (_field, review) => {
    expect(
      issuesOf({ routes: { implement: opus, review }, secondReading: { tiers: ["T3"] } }),
    ).toBeUndefined();
  });
});

const EVERY_ROLE_NAMED = {
  implement: { ...opus, whileHeld: sonnet },
  review: { ...sonnet, whileHeld: codex },
  compete: [haiku],
};

const NOBODY_NAMED = PolicySchema.parse({ routes: EVERY_ROLE_NAMED });
const low = { ...opus, effort: "low" } as const;
const LOW_NAMED = PolicySchema.parse({ routes: EVERY_ROLE_NAMED, secondReading: { route: low } });

describe("who reads a change again", () => {
  it.each<[string, Policy, Route[], Route | undefined]>([
    ["the route named for it, of a change that nobody reviewed", LOW_NAMED, [], low],
    ["the route named for it, when others reviewed the change", LOW_NAMED, [opus, sonnet], low],
    ["the first of the policy, when the route named for it reviewed the change", LOW_NAMED, [low], opus],
    ["the first of the policy, when none is named and nobody reviewed", NOBODY_NAMED, [], opus],
    ["the one that the first uses while held", NOBODY_NAMED, [opus], sonnet],
    ["the one that the reviewer uses while held", NOBODY_NAMED, [sonnet, opus], codex],
    ["the last one left", NOBODY_NAMED, [codex, opus, sonnet], haiku],
    ["nobody, when every route reviewed the change", NOBODY_NAMED, [haiku, codex, opus, sonnet], undefined],
    ["nobody, when the one named reviewed it too", LOW_NAMED, [low, haiku, codex, opus, sonnet], undefined],
  ])("is %s", (_who, limits, reviewers, reader) => {
    expect(secondReaderOf(limits, reviewers)).toStrictEqual(reader);
  });

  const reviewers = fc.array(route, { maxLength: RUNTIMES.length * (MODELS.length + 1) });

  it("is never a route that reviewed the change, and is nobody only when every route of the policy did", async () => {
    await fc.assert(
      fc.property(policy, reviewers, (limits, reviewed) => {
        const reader = secondReaderOf(limits, reviewed);
        if (reader !== undefined) {
          expect(reviewed).not.toContainEqual(reader);
          return;
        }
        const { compete, ...alone } = limits.routes;
        for (const named of [...Object.values(alone), ...compete, limits.secondReading.route]) {
          if (named === undefined) continue;
          const { whileHeld, ...own } = { whileHeld: undefined, ...named };
          expect(reviewed).toContainEqual(own);
          if (whileHeld !== undefined) expect(reviewed).toContainEqual(whileHeld);
        }
      }),
    );
  });

  it("is the route that the policy names for it, whenever that one reviewed nothing", async () => {
    await fc.assert(
      fc.property(policy, route, reviewers, (limits, named, all) => {
        const naming = PolicySchema.parse({ ...limits, secondReading: { route: named } });
        const others = all.filter(({ runtime, model }) => runtime !== named.runtime || model !== named.model);
        expect(secondReaderOf(naming, others)).toEqual(named);
      }),
    );
  });

  it("is somebody for every policy that names a tier, when one route alone reviewed the change", async () => {
    await fc.assert(
      fc.property(policy, route, (limits, reviewer) => {
        fc.pre(limits.secondReading.tiers.length > 0);
        expect(secondReaderOf(limits, [reviewer])).toBeDefined();
      }),
    );
  });
});
