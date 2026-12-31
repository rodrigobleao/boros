import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { LADDER_LIMITS } from "../testing/ladder-end.ts";
import { givePlace, READING, UNTIL } from "../testing/sessions-that-read.ts";
import { effectsOfTurn, gaveUp, start, told } from "../testing/telling.ts";
import { apply } from "../testing/walk.ts";

const roles = {
  plan: { runtime: "planner", whileHeld: { runtime: "planner-aside" } },
  implement: { runtime: "implementer" },
  diagnose: { runtime: "diagnoser", whileHeld: { runtime: "diagnoser-aside" } },
  review: { runtime: "reader", whileHeld: { runtime: "reader-aside" } },
};
const ROLE_OF_WORK: Readonly<Record<string, string>> = {
  planning: "planner",
  diagnosis: "diagnoser",
  replanning: "planner",
  analysis: "diagnoser",
  review: "reader",
};

describe("the route on which work that gave its place goes on", () => {
  const limits = PolicySchema.parse({ ...LADDER_LIMITS, routes: roles });
  const holdOf = (runtime: string) => ({ runtime, until: UNTIL, why: "Out of quota." });

  it.each(READING)(
    "is the one of its role for $session while its own is held",
    ({ work, gave, route, report }) => {
      const role = ROLE_OF_WORK[work] ?? "";
      const own = { runtime: role };
      const heldNow = (...runtimes: string[]) => ({ type: "StartWork", held: runtimes.map(holdOf) });
      const toOwn = told(limits, gave, heldNow(route.runtime));
      expect(toOwn.events).toMatchObject([{ type: "PlaceTakenAgain", route: own }]);
      expect(toOwn.events[0]).not.toHaveProperty("standsInFor");
      expect(effectsOfTurn(toOwn)).toMatchObject([{ route: own, session: "cut-short" }]);
      const aside = told(limits, gave, heldNow(route.runtime, role));
      const standIn = { runtime: `${role}-aside` };
      expect(aside.events).toMatchObject([{ route: standIn, standsInFor: own }]);
      expect(aside.after).toMatchObject({ standsInFor: own });
      const cutAside = { ...gaveUp, type: report };
      const again = told(limits, aside.after, givePlace, cutAside, start);
      expect(again.events).toMatchObject([{ type: "PlaceTakenAgain", route: standIn, standsInFor: own }]);
    },
  );

  it("stays the one of a diagnosis when the policy names nobody for it any more", () => {
    const found = READING.find(({ work }) => work === "diagnosis");
    if (found === undefined) throw new Error("There is no diagnosis.");
    const { diagnose: _diagnose, ...others } = roles;
    const without = PolicySchema.parse({ ...LADDER_LIMITS, routes: others });
    const held = [holdOf(found.route.runtime)];
    const [taken] = apply(found.gave, Object({ type: "StartWork", held }), without).events;
    expect(taken).toMatchObject({ type: "PlaceTakenAgain", route: found.route });
    const aside = { ...Object(found.gave), standsInFor: { runtime: "its-own" } };
    const [back] = apply(aside, Object({ type: "StartWork", held }), without).events;
    expect(back).toMatchObject({ route: { runtime: "its-own" } });
  });
});
