import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema, routesNamedByPolicy } from "../../index.ts";
import { policy } from "../../testing/arbitraries.ts";

const opus = { runtime: "claude", model: "opus", effort: "high" } as const;
const sonnet = { runtime: "claude", model: "sonnet" } as const;
const codex = { runtime: "codex", variant: "fast" } as const;
const haiku = { runtime: "claude", model: "haiku" } as const;

const EVERY_ROUTE = PolicySchema.parse({
  routes: {
    implement: { ...opus, whileHeld: sonnet },
    plan: { runtime: "codex", whileHeld: opus },
    review: sonnet,
    rescue: { ...opus, whileHeld: codex },
    interview: { ...haiku, whileHeld: codex },
    propose: { ...codex, whileHeld: sonnet },
    diagnose: { ...sonnet, whileHeld: opus },
    compete: [{ ...codex, whileHeld: opus }, haiku, { ...sonnet, whileHeld: haiku }],
  },
});

describe("the routes that a policy names", () => {
  it("are every route of a policy that names them all, in its order, the diagnosis and each contender with its place among them", () => {
    expect(routesNamedByPolicy(EVERY_ROUTE)).toStrictEqual([
      { kind: "implement", route: { ...opus, whileHeld: sonnet } },
      { kind: "plan", route: { runtime: "codex", whileHeld: opus } },
      { kind: "review", route: sonnet },
      { kind: "rescue", route: { ...opus, whileHeld: codex } },
      { kind: "interview", route: { ...haiku, whileHeld: codex } },
      { kind: "propose", route: { ...codex, whileHeld: sonnet } },
      { kind: "diagnose", route: { ...sonnet, whileHeld: opus } },
      { kind: "compete", place: 0, route: { ...codex, whileHeld: opus } },
      { kind: "compete", place: 1, route: haiku },
      { kind: "compete", place: 2, route: { ...sonnet, whileHeld: haiku } },
    ]);
  });

  it("are only who implements, for a policy that names no other: nothing falls back to that route", () => {
    const only = PolicySchema.parse({ routes: { implement: { ...opus, whileHeld: sonnet } } });
    expect(routesNamedByPolicy(only)).toStrictEqual([
      { kind: "implement", route: { ...opus, whileHeld: sonnet } },
    ]);
  });

  it("leave out a kind of work between others that the policy does not name", () => {
    const some = PolicySchema.parse({ routes: { implement: opus, review: codex, compete: [sonnet] } });
    expect(routesNamedByPolicy(some)).toStrictEqual([
      { kind: "implement", route: opus },
      { kind: "review", route: codex },
      { kind: "compete", place: 0, route: sonnet },
    ]);
  });

  it("are, for any policy, who implements first, one for each route it names, and its contenders in their places", async () => {
    await fc.assert(
      fc.property(policy, (limits) => {
        const walked = routesNamedByPolicy(limits);
        const { compete, ...alone } = limits.routes;
        const named = Object.values(alone).filter((route) => route !== undefined);
        expect(walked[0]).toStrictEqual({ kind: "implement", route: limits.routes.implement });
        expect(walked).toHaveLength(named.length + compete.length);
        const contenders = walked.filter((each) => each.kind === "compete");
        expect(contenders).toStrictEqual(compete.map((route, place) => ({ kind: "compete", place, route })));
      }),
    );
  });
});
