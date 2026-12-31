import type { Route, RuntimeName } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import {
  analystRoutingOf,
  diagnoseRoutingOf,
  type Hands,
  planRoutingOf,
  type Routing,
  reviewRoutingOf,
  runRoutingOf,
} from "../policy/routing.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import type { GavePlace, MayHaveGivenPlace } from "./progress.ts";
import type { Hold, Reading } from "./state.ts";

/**
 * What the scheduler and the rules of a stream read of the holds of runtimes: which route takes
 * work, and which one work goes to when the route of its role is held.
 */

/**
 * Until when the routes of one runtime take no work, by the model that the runtime refused. The hold
 * of the whole runtime is an entry of its own, under no model, and it holds every route of the runtime.
 */
export type RuntimeHolds = ReadonlyMap<string | undefined, Instant>;

export type Holds = ReadonlyMap<RuntimeName, RuntimeHolds>;

/** A hold as the scheduler reads it: of which runtime, of which model of it, and until when. */
type Held = { readonly runtime: RuntimeName; readonly model?: string | undefined; readonly until: Instant };

/** The later of an instant and of one that may not be known yet. */
function laterOfTwoInstants(known: Instant | undefined, until: Instant): Instant {
  return InstantSchema.parse(Math.max(known ?? until, until));
}

/**
 * Until when each runtime, and each model of a runtime, takes no work, of the holds given. A
 * refusal of the whole runtime stays apart from those of its models, and of two holds of the same
 * the later one counts.
 */
export function holdsFrom(held: Iterable<Held>): Holds {
  const holds = new Map<RuntimeName, Map<string | undefined, Instant>>();
  for (const { runtime, model, until } of held) {
    const ofRuntime = holds.get(runtime) ?? new Map<string | undefined, Instant>();
    holds.set(runtime, ofRuntime.set(model, laterOfTwoInstants(ofRuntime.get(model), until)));
  }
  return holds;
}

/**
 * Until when a route takes no work, or nothing when it takes work at `now`. A route is held by a
 * hold of its whole runtime, and by one of its runtime and its exact model: a route with no model,
 * or with another one, is not held by a hold of one model. Held by both, it waits for the later.
 * A route with no model reads the hold of the whole runtime twice, which changes nothing.
 */
export function heldUntil(holds: Holds, route: Route, now: Instant): Instant | undefined {
  const ofRuntime = holds.get(route.runtime);
  return [ofRuntime?.get(undefined), ofRuntime?.get(route.model)].reduce<Instant | undefined>(
    (held, until) => (until === undefined || until <= now ? held : laterOfTwoInstants(held, until)),
    undefined,
  );
}

export type RoutingOfStart = Routing & Partial<GavePlace>;

export function routingOfNextRun(policy: Policy, ready: Hands & MayHaveGivenPlace): RoutingOfStart {
  return { ...runRoutingOf(policy, ready), ...ready.gavePlace };
}

function routingOfReading(policy: Policy, { status }: Reading): Routing | undefined {
  switch (status) {
    case "planning":
    case "replanning":
      return planRoutingOf(policy);
    case "diagnosing":
      return diagnoseRoutingOf(policy);
    case "analyzing":
      return analystRoutingOf(policy);
    case "reviewing":
      return reviewRoutingOf(policy);
  }
}

export function routingOfReadingGoingOn(policy: Policy, reading: Reading): RoutingOfStart {
  const route = reading.status === "reviewing" ? reading.reviewer : reading.route;
  const { standsInFor } = reading;
  const ofRole = routingOfReading(policy, reading) ?? { own: standsInFor ?? route, whileHeld: undefined };
  return { ...ofRole, goesOnBy: { route, ...(standsInFor === undefined ? {} : { standsInFor }) } };
}

/** The route that work goes to, and the route of its role that it stands in for, when it is not that one. */
export type Start = { readonly route: Route; readonly standsInFor?: Route };

/**
 * Where work of a role starts, given which routes are held: on its own route when that one takes
 * work, or else on the route that the policy names for while it is held, when that one takes work.
 * Nothing when neither does, and then the work waits for the first of the two to take work again.
 */
function startWhere(routing: RoutingOfStart, held: (route: Route) => boolean): Start | undefined {
  if (routing.goesOnBy !== undefined && !held(routing.goesOnBy.route)) return routing.goesOnBy;
  if (!held(routing.own)) return { route: routing.own };
  const { whileHeld } = routing;
  if (whileHeld === undefined || held(whileHeld)) return undefined;
  return { route: whileHeld, standsInFor: routing.own };
}

/** Where work of a role starts at `now`, given until when each runtime and model takes no work. */
export function startOn(routing: RoutingOfStart, holds: Holds, now: Instant): Start | undefined {
  return startWhere(routing, (route) => heldUntil(holds, route, now) !== undefined);
}

/**
 * Where work of a role starts, given the holds in force at the instant it starts, which is all
 * there is to know of that instant: each of them ends after it, whichever instant it is. The
 * choice is the one of `startOn`, made by the same rule.
 */
export function startAmong(routing: RoutingOfStart, inForce: readonly Held[]): Start | undefined {
  return startWhere(routing, (route) => inForce.some((hold) => isHoldOfRoute(hold, route)));
}

/** Whether a hold keeps a route waiting while it lasts: a hold of its whole runtime, or of its exact model. */
function isHoldOfRoute(hold: Held, route: Route): boolean {
  return hold.runtime === route.runtime && (hold.model === undefined || hold.model === route.model);
}

/**
 * The hold known that a route waits for longest, whether it ended or not, and of two that end
 * together the one known first. Nothing when none holds it.
 */
export function holdOn(known: readonly Hold[], route: Route): Hold | undefined {
  return known
    .filter((hold) => isHoldOfRoute(hold, route))
    .reduce<Hold | undefined>(
      (held, hold) => (held === undefined || hold.until > held.until ? hold : held),
      undefined,
    );
}

/**
 * The holds known, with one more: it takes the place of a hold of the same runtime and model that
 * ends earlier, and adds nothing when one ends as late or later. Each runtime and model is there once.
 */
export function rememberLatestHold(known: readonly Hold[], hold: Hold | undefined): readonly Hold[] {
  if (hold === undefined) return known;
  const isSameRuntimeAndModel = (each: Hold) => each.runtime === hold.runtime && each.model === hold.model;
  if (known.some((each) => isSameRuntimeAndModel(each) && each.until >= hold.until)) return known;
  return [...known.filter((each) => !isSameRuntimeAndModel(each)), hold];
}

/**
 * Where an ask that a runtime put off goes next, of the two routes of its role: to the one whose
 * hold ends first, as the stream knows them, and to its own when they end together. A route with
 * no hold known goes first of all, its own before the other, and one whose hold ended is asked at
 * once. The kernel reads no clock, so this is decided from the instants alone. `asked` is the route
 * that was refused, and `standsInFor` the route it stood in for. Nothing when the next ask goes to
 * that same route, as it always does for a role that names no route to use while it is held.
 */
export function movedAfter(
  asked: Route,
  standsInFor: Route | undefined,
  whileHeld: Route | undefined,
  known: readonly Hold[],
): Start | undefined {
  const own = standsInFor ?? asked;
  const other = standsInFor === undefined ? whileHeld : asked;
  if (other === undefined) return undefined;
  const ownUntil = holdOn(known, own)?.until;
  const otherUntil = holdOn(known, other)?.until;
  const toOther = ownUntil !== undefined && (otherUntil === undefined || otherUntil < ownUntil);
  if (toOther === (standsInFor !== undefined)) return undefined;
  return toOther ? { route: other, standsInFor: own } : { route: own };
}
