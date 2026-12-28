import type { Route } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

function nameRuntimeAndModel({ runtime, model }: Route): string {
  return model === undefined ? runtime : `${runtime}/${model}`;
}

export function ranBy({ route, standsInFor }: Extract<StoredEvent["body"], { type: "RunStarted" }>): string {
  const by = nameRuntimeAndModel(route);
  return standsInFor === undefined
    ? by
    : `${by}, in place of ${nameRuntimeAndModel(standsInFor)}, which was held`;
}

export function madeBy(history: readonly StoredEvent[], step: number): string | undefined {
  const started = history.findLast((event) => event.body.type === "RunStarted" && event.body.step === step);
  if (started?.body.type !== "RunStarted") return undefined;
  return ranBy(started.body);
}
