import type { Route } from "../work/run.ts";
import type { Policy } from "./policy.ts";

/** Whose hands a stream is in: the ones it was handed to when its usual route could not finish a step. */
export type Hands = { readonly rescued: boolean; readonly contender: number | undefined };

/**
 * Who carries out a run of a step: the usual route, the rescue once the stream was handed to it, or
 * the contender that took it after the rescue.
 */
export function routeOf(policy: Policy, hands: Hands): Route {
  const { implement, rescue, compete } = policy.routes;
  // No place is the place of a stream that no contender holds, or of one whose contender the policy no longer names.
  const contender = compete.find((_, place) => place === hands.contender);
  return contender ?? (hands.rescued ? (rescue ?? implement) : implement);
}

/** Who plans a stream: the route named for it, or the one that implements when there is no other. */
export function plannerOf(policy: Policy): Route {
  return policy.routes.plan ?? policy.routes.implement;
}

/** Who proposes what boros improves by itself: the route named for it, or whoever plans when there is no other. */
export function proposerOf(policy: Policy): Route {
  return policy.routes.propose ?? plannerOf(policy);
}

/** Who reviews a change: the route named for it, or the one that implements when there is no other. */
export function reviewerOf(policy: Policy): Route {
  return policy.routes.review ?? policy.routes.implement;
}
