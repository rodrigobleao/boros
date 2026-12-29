import { type NamedRoute, type Policy, type Route, routesNamedByPolicy } from "@boros/kernel";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application } from "../ports.ts";
import type { RunEnding } from "./run-contract.ts";

export const TROUBLE_SUBJECT_OF_A_MODEL = "the model ";

type PlaceOfPolicyFile = { readonly written: string; readonly route: Route };

function nameEntryOfPolicyFile(named: NamedRoute): { readonly own: string; readonly whileHeld: string } {
  if (named.kind !== "compete") {
    return { own: `\`routes.${named.kind}\``, whileHeld: `\`routes.${named.kind}.whileHeld\`` };
  }
  const entry = `entry ${named.place + 1} of \`routes.compete\``;
  return { own: entry, whileHeld: `\`whileHeld\` of ${entry}` };
}

function listPlacesOfNamedRoute(named: NamedRoute): PlaceOfPolicyFile[] {
  const entry = nameEntryOfPolicyFile(named);
  const own = { written: entry.own, route: named.route };
  const { whileHeld } = named.route;
  return whileHeld === undefined ? [own] : [own, { written: entry.whileHeld, route: whileHeld }];
}

function listPlacesThatUseModel(policy: Policy, { runtime, model }: Route): string[] {
  return routesNamedByPolicy(policy)
    .flatMap(listPlacesOfNamedRoute)
    .filter(({ route }) => route.runtime === runtime && route.model === model)
    .map(({ written }) => written);
}

function nameModelOfRoute({ runtime, model }: Route): string {
  return model === undefined
    ? `that the runtime ${runtime} uses for a route that names none`
    : `${model} of the runtime ${runtime}`;
}

function describeMissingModel(policy: Policy, route: Route): string {
  const missing = `The model ${nameModelOfRoute(route)} does not exist, or the account may not use it, and waiting does not bring it back.`;
  const places = listPlacesThatUseModel(policy, route);
  if (places.length === 0) {
    return `${missing} No place of the policy file uses it now: the work that still asks for it was put off before that file changed.`;
  }
  return `${missing} Put a model that the account may use in these places of the policy file, and start boros again: ${places.join(", ")}.`;
}

export function tellWhetherModelIsMissing(
  app: Pick<Application, "policy" | "troubles">,
  route: Route,
  ending: RunEnding,
): void {
  const subject = subjectThatMayWorkAgain(`${TROUBLE_SUBJECT_OF_A_MODEL}${nameModelOfRoute(route)}`);
  if (ending.kind === "answered") app.troubles.tell(subject, []);
  if (ending.kind === "postponed" && ending.modelMissing === true) {
    app.troubles.tell(subject, [describeMissingModel(app.policy, route)]);
  }
}
