import { describe, expect, it } from "vitest";
import { RouteSchema } from "../../work/run.ts";
import { PolicySchema } from "../policy.ts";
import {
  analystRoutingOf,
  diagnoseRoutingOf,
  interviewerOf,
  interviewRoutingOf,
  plannerOf,
  planRoutingOf,
  proposeRoutingOf,
  proposerOf,
  reviewerOf,
  reviewRoutingOf,
  routeOf,
  runRoutingOf,
} from "../routing.ts";

const opus = { runtime: "claude", model: "opus", effort: "high" } as const;
const sonnet = { runtime: "claude", model: "sonnet" };
const codex = { runtime: "codex", variant: "fast" };

/** Every route of a policy names one to use while it is held, each a different one. */
const NAMED = PolicySchema.parse({
  routes: {
    implement: { ...opus, whileHeld: sonnet },
    plan: { runtime: "codex", whileHeld: opus },
    review: { ...sonnet, whileHeld: codex },
    rescue: { ...opus, whileHeld: codex },
    interview: { ...sonnet, whileHeld: codex },
    propose: { ...codex, whileHeld: sonnet },
    diagnose: { ...sonnet, whileHeld: opus },
    compete: [{ ...codex, whileHeld: opus }],
  },
});

const USUAL = { rescued: false, contender: undefined };

describe("a route of the policy that names one to use while it is held", () => {
  it("parses, and a policy without one parses as it did, with no such field", () => {
    expect(NAMED.routes.implement).toEqual({ ...opus, whileHeld: sonnet });
    const plain = PolicySchema.parse({ routes: { implement: opus } });
    expect(plain.routes.implement).toStrictEqual(opus);
    expect(runRoutingOf(plain, USUAL)).toStrictEqual({ own: opus, whileHeld: undefined });
  });

  it("names a plain route, with no route to use behind it, and no field that a route does not have", () => {
    const behind = { routes: { implement: { ...opus, whileHeld: { ...sonnet, whileHeld: codex } } } };
    expect(PolicySchema.safeParse(behind).success).toBe(false);
    const unknown = { routes: { implement: { ...opus, whileHeld: { ...sonnet, speed: "fast" } } } };
    expect(PolicySchema.safeParse(unknown).success).toBe(false);
    expect(PolicySchema.safeParse({ routes: { implement: { ...opus, whileheld: sonnet } } }).success).toBe(
      false,
    );
  });

  it("gives each role its own route and the one to use while it is held, as the policy names them", () => {
    expect(runRoutingOf(NAMED, USUAL)).toStrictEqual({ own: opus, whileHeld: sonnet });
    expect(runRoutingOf(NAMED, { rescued: true, contender: undefined })).toStrictEqual({
      own: opus,
      whileHeld: codex,
    });
    expect(runRoutingOf(NAMED, { rescued: true, contender: 0 })).toStrictEqual({
      own: codex,
      whileHeld: opus,
    });
    expect(planRoutingOf(NAMED)).toStrictEqual({ own: { runtime: "codex" }, whileHeld: opus });
    expect(reviewRoutingOf(NAMED)).toStrictEqual({ own: sonnet, whileHeld: codex });
    expect(proposeRoutingOf(NAMED)).toStrictEqual({ own: codex, whileHeld: sonnet });
    expect(interviewRoutingOf(NAMED)).toStrictEqual({ own: sonnet, whileHeld: codex });
    expect(diagnoseRoutingOf(NAMED)).toStrictEqual({ own: sonnet, whileHeld: opus });
    expect(diagnoseRoutingOf(PolicySchema.parse({ routes: { implement: opus } }))).toBeUndefined();
  });

  it("gives an analyst the two routes of the diagnosis, or those of whoever plans when none is named", () => {
    expect(analystRoutingOf(NAMED)).toStrictEqual({ own: sonnet, whileHeld: opus });
    const { diagnose: _, ...withoutDiagnosis } = NAMED.routes;
    const plannedOnly = PolicySchema.parse({ routes: withoutDiagnosis });
    expect(analystRoutingOf(plannedOnly)).toStrictEqual({ own: { runtime: "codex" }, whileHeld: opus });
    const only = PolicySchema.parse({ routes: { implement: { ...opus, whileHeld: sonnet } } });
    expect(analystRoutingOf(only)).toStrictEqual({ own: opus, whileHeld: sonnet });
  });

  it("gives whoever answers an interview the two routes of whoever plans, when the policy names none for it", () => {
    const { interview: _, ...withoutInterview } = NAMED.routes;
    const planned = PolicySchema.parse({ routes: withoutInterview });
    expect(interviewRoutingOf(planned)).toStrictEqual({ own: { runtime: "codex" }, whileHeld: opus });
    const only = PolicySchema.parse({ routes: { implement: { ...opus, whileHeld: sonnet } } });
    expect(interviewRoutingOf(only)).toStrictEqual({ own: opus, whileHeld: sonnet });
  });

  it("is not lent by whoever plans to an interview whose own route names none", () => {
    const routes = { ...NAMED.routes, interview: sonnet };
    expect(interviewRoutingOf(PolicySchema.parse({ routes }))).toStrictEqual({
      own: sonnet,
      whileHeld: undefined,
    });
  });

  it("is left out of the route that goes into events and effects, which keep it as a route is written", () => {
    const routes = [routeOf(NAMED, USUAL), plannerOf(NAMED), reviewerOf(NAMED), proposerOf(NAMED)];
    expect(routes).toStrictEqual([opus, { runtime: "codex" }, sonnet, codex]);
    expect(interviewerOf(NAMED)).toStrictEqual(sonnet);
    for (const route of routes) expect(RouteSchema.parse(route)).toStrictEqual(route);
  });

  it("goes with its route to a role that falls to it: a plan and a review to whoever implements, a proposal to whoever plans", () => {
    const only = PolicySchema.parse({ routes: { implement: { ...opus, whileHeld: sonnet } } });
    expect(planRoutingOf(only)).toStrictEqual({ own: opus, whileHeld: sonnet });
    expect(reviewRoutingOf(only)).toStrictEqual({ own: opus, whileHeld: sonnet });
    expect(proposeRoutingOf(only)).toStrictEqual({ own: opus, whileHeld: sonnet });
    expect(runRoutingOf(only, { rescued: true, contender: undefined })).toStrictEqual({
      own: opus,
      whileHeld: sonnet,
    });
  });
});
