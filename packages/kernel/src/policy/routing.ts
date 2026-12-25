import { isSameRoute, type Route } from "../work/run.ts";
import { type Policy, type PolicyRoute, PolicySchema } from "./policy.ts";

/** Who does each kind of work under a policy, and who does it while that route is held. */

/** Whose hands a stream is in: the ones it was handed to when its usual route could not finish a step. */
export type Hands = { readonly rescued: boolean; readonly contender: number | undefined };

/**
 * Who does one kind of work: its own route, and the route to use while that one is held, when the
 * policy names one. Both are plain routes, as events and effects keep them.
 */
export type Routing = { readonly own: Route; readonly whileHeld: Route | undefined };

/** A route of the policy taken apart: the route itself, and the one that it names to use while it is held. */
export function routingOf(route: PolicyRoute): Routing {
  const { whileHeld, ...own } = route;
  return { own, whileHeld };
}

function implementingRouteOf(policy: Policy, hands: Hands): PolicyRoute {
  const { implement, rescue, compete } = policy.routes;
  // No place is the place of a stream that no contender holds, or of one whose contender the policy no longer names.
  const contender = compete.find((_, place) => place === hands.contender);
  return contender ?? (hands.rescued ? (rescue ?? implement) : implement);
}

const planningRouteOf = (policy: Policy): PolicyRoute => policy.routes.plan ?? policy.routes.implement;

const reviewingRouteOf = (policy: Policy): PolicyRoute => policy.routes.review ?? policy.routes.implement;

/** Who carries out a run of a step, and who does it while that route is held. See `routeOf`. */
export function runRoutingOf(policy: Policy, hands: Hands): Routing {
  return routingOf(implementingRouteOf(policy, hands));
}

/** Who plans a stream, and who does it while that route is held. See `plannerOf`. */
export function planRoutingOf(policy: Policy): Routing {
  return routingOf(planningRouteOf(policy));
}

/** Who reviews a change, and who does it while that route is held. See `reviewerOf`. */
export function reviewRoutingOf(policy: Policy): Routing {
  return routingOf(reviewingRouteOf(policy));
}

/** Who says why a step keeps failing, and who does it while that route is held. Nothing when that rung is not named. */
export function diagnoseRoutingOf(policy: Policy): Routing | undefined {
  const { diagnose } = policy.routes;
  return diagnose === undefined ? undefined : routingOf(diagnose);
}

/** Who proposes what boros improves by itself, and who does it while that route is held. See `proposerOf`. */
export function proposeRoutingOf(policy: Policy): Routing {
  return routingOf(policy.routes.propose ?? planningRouteOf(policy));
}

/**
 * Who carries out a run of a step: the usual route, the rescue once the stream was handed to it, or
 * the contender that took it after the rescue.
 */
export function routeOf(policy: Policy, hands: Hands): Route {
  return runRoutingOf(policy, hands).own;
}

/** Who plans a stream: the route named for it, or the one that implements when there is no other. */
export function plannerOf(policy: Policy): Route {
  return planRoutingOf(policy).own;
}

/** Who proposes what boros improves by itself: the route named for it, or whoever plans when there is no other. */
export function proposerOf(policy: Policy): Route {
  return proposeRoutingOf(policy).own;
}

/** Who reviews a change: the route named for it, or the one that implements when there is no other. */
export function reviewerOf(policy: Policy): Route {
  return reviewRoutingOf(policy).own;
}

type Routes = Policy["routes"];

type RouteName = keyof Routes;

export type NamedRoute =
  | { readonly kind: Exclude<RouteName, "compete">; readonly route: PolicyRoute }
  | { readonly kind: "compete"; readonly place: number; readonly route: PolicyRoute };

const ROUTE_NAMES_IN_POLICY_ORDER = PolicySchema.unwrap().shape.routes.unwrap().keyof().options;

function routesUnderName(routes: Routes, name: RouteName): NamedRoute[] {
  if (name === "compete") return routes.compete.map((route, place) => ({ kind: name, place, route }));
  const route = routes[name];
  return route === undefined ? [] : [{ kind: name, route }];
}

export function routesNamedByPolicy(policy: Policy): NamedRoute[] {
  return ROUTE_NAMES_IN_POLICY_ORDER.flatMap((name) => routesUnderName(policy.routes, name));
}

function plainRoutesNamedByPolicy(policy: Policy): Route[] {
  return routesNamedByPolicy(policy).flatMap(({ route }) => {
    const { own, whileHeld } = routingOf(route);
    return whileHeld === undefined ? [own] : [own, whileHeld];
  });
}

export function secondReaderOf(policy: Policy, reviewers: readonly Route[]): Route | undefined {
  const { route } = policy.secondReading;
  const inOrder = [...(route === undefined ? [] : [route]), ...plainRoutesNamedByPolicy(policy)];
  return inOrder.find((candidate) => !reviewers.some((reviewer) => isSameRoute(candidate, reviewer)));
}
