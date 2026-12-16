import {
  type AddableAi,
  type Effort,
  RoutingPreview,
  type RoutingPreviewRequest,
  RoutingState,
  type RuntimeId,
} from "@boros/shared";
import { api } from "../../lib/api";
import { withEffort } from "../../lib/models";
import {
  addChoices,
  applyRoutingPatch,
  newAi,
  type RoutingPatch,
  removalQuestion,
  removeAi,
  routingPatch,
  unusableWarning,
} from "../../lib/routing";

export type AiEdit =
  | { kind: "runtime"; runtime: RuntimeId; change: { enabled: boolean } | { models: string[] } }
  | { kind: "add"; choice: AddableAi }
  | { kind: "effort"; id: string; effort: Effort | "" }
  | { kind: "remove"; id: string }
  | { kind: "matrix"; patch: RoutingPatch };

export async function fetchRouting(): Promise<RoutingState> {
  return RoutingState.parse(await api<unknown>("GET", "/api/routing"));
}

export async function previewRouting(draft: RoutingPreviewRequest): Promise<RoutingPreview> {
  return RoutingPreview.parse(await api<unknown>("POST", "/api/routing/preview", draft));
}

async function confirmRouting(draft: RoutingPreviewRequest): Promise<boolean> {
  const warning = unusableWarning((await previewRouting(draft)).unusable);
  return !warning || window.confirm(warning);
}

/** Run inside the page's mutation queue. Settings replaces arrays, so each edit starts from the last save. */
export async function saveAiEdit(edit: AiEdit, save: (patch: unknown) => Promise<boolean>): Promise<boolean> {
  if (edit.kind === "runtime") {
    const { runtime, change } = edit;
    if (
      "enabled" in change &&
      change.enabled &&
      !window.confirm(`Enable ${runtime} to run AI work on this Mac?`)
    )
      return false;
    return save({ runtimes: { [runtime]: change } });
  }

  const latest = await fetchRouting();
  const routingRevision = latest.revision;
  const ais = latest.catalogue.map(({ ai }) => ai);
  switch (edit.kind) {
    case "matrix": {
      // The on-screen preview can predate a change to another cell, including a newly inherited default.
      const matrix = applyRoutingPatch(latest.matrix, edit.patch);
      if (!(await confirmRouting({ matrix }))) return false;
      return save({ routingRevision, routing: { matrix: edit.patch } });
    }
    case "add": {
      const offer = addChoices(latest.addable, ais).find(
        ({ runtime, model }) => runtime === edit.choice.runtime && model === edit.choice.model,
      );
      if (!offer) return false;
      return save({ routingRevision, ais: [...ais, newAi(ais, offer)] });
    }
    case "effort":
      if (!ais.some((ai) => ai.id === edit.id)) return false;
      return save({
        routingRevision,
        ais: ais.map((ai) => (ai.id === edit.id ? withEffort(ai, edit.effort) : ai)),
      });
    case "remove": {
      if (!ais.some((ai) => ai.id === edit.id)) return false;
      const removed = removeAi(ais, latest.matrix, edit.id);
      if (!removed.ok) throw new Error(removed.reason);
      if (!window.confirm(removalQuestion(edit.id, removed.cells))) return false;
      if (removed.cells.length === 0) return save({ routingRevision, ais: removed.ais });
      if (!(await confirmRouting({ matrix: removed.matrix, ais: removed.ais }))) return false;
      return save({
        routingRevision,
        ais: removed.ais,
        routing: { matrix: routingPatch(latest.matrix, removed.matrix) },
      });
    }
  }
}
