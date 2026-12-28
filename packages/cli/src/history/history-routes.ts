import type { Route } from "@boros/kernel";

/** How the history of a stream names who did its work, and what work waited for. */

export function routeShown(route: Route): string {
  return [route.runtime, route.model, route.effort, route.variant].filter(Boolean).join(" ");
}

/** Work as its event says who does it: a route, and the route of its role that this one stands in for. */
type Started = { readonly route: Route; readonly standsInFor?: Route | undefined };

/**
 * Who does the work that an event starts. Work on the route that its role names to use while its
 * own is held says so, and names the held route, so that nobody reads it as work of that one.
 */
export function byShown({ route, standsInFor }: Started): string {
  const by = `by ${routeShown(route)}`;
  return standsInFor === undefined ? by : `${by}, in place of ${routeShown(standsInFor)}, which was held`;
}

/** What work that was put off waits for: a whole runtime, or one model of it when the refusal named one. */
export function heldShown(hold: { readonly runtime: string; readonly model?: string | undefined }): string {
  return hold.model === undefined ? hold.runtime : `${hold.runtime} ${hold.model}`;
}

/**
 * Who is asked next, when an ask that was put off goes to another route than the one that refused
 * it: the other route of its role, in place of the held one, or back to its own. Nothing when the
 * same route is asked again, as in every history written before a route could stand in for another.
 */
export function nextShown(movesTo: Started | undefined): string {
  return movesTo === undefined ? "" : `, next ${byShown(movesTo)}`;
}
