import {
  CardModelResponse,
  type Effort,
  type ModelCatalogueAi,
  ModelCatalogueResponse,
  type ModelOverride,
} from "@boros/shared";
import { api } from "./api";

/** One selectable row of the Bite dropdown: a model of an AI, with an effort when the AI takes them. */
export type ModelChoice = { value: ModelOverride; label: string };

/** The rows of one AI: each model, and each model with each effort the AI supports. */
export function aiChoices(ai: ModelCatalogueAi): ModelChoice[] {
  return ai.models.flatMap((m) =>
    ai.efforts.length === 0
      ? [{ value: { runtime: ai.runtime, model: m.id }, label: m.label }]
      : ai.efforts.map((effort) => ({
          value: { runtime: ai.runtime, model: m.id, effort },
          label: `${m.label} · ${effort}`,
        })),
  );
}

export function sameChoice(a: ModelOverride, b: ModelOverride): boolean {
  return a.runtime === b.runtime && a.model === b.model && (a.effort ?? null) === (b.effort ?? null);
}

/** What the heart says a card runs on: its override, or `default` when it has none. */
export type InUse = CardModelResponse["inUse"];

/** Whether a row of the dropdown is the entry in use; no row is while the card runs on the default. */
export function isInUse(current: InUse | undefined, choice: ModelOverride): boolean {
  return current !== undefined && current !== "default" && sameChoice(current, choice);
}

/** The 'In use' line of the dropdown. */
export function inUseText(current: InUse | undefined): string {
  if (current === undefined) return "…";
  return current === "default" ? "default" : modelText(current);
}

/** A card's model as a short text: `claude · opus · high`. */
export function modelText(m: ModelOverride): string {
  return [m.runtime, m.model, m.effort satisfies Effort | undefined].filter(Boolean).join(" · ");
}

/** The chip a card shows for its override; null without one. */
export function modelChip(card: { modelOverride?: ModelOverride }): string | null {
  return card.modelOverride ? modelText(card.modelOverride) : null;
}

const base = (project: string, id: string) =>
  `/api/cards/${encodeURIComponent(project)}/${encodeURIComponent(id)}/model`;

export async function loadCatalogue(): Promise<ModelCatalogueResponse> {
  return ModelCatalogueResponse.parse(await api("GET", "/api/models"));
}

export async function loadCardModel(project: string, id: string): Promise<CardModelResponse> {
  return CardModelResponse.parse(await api("GET", base(project, id)));
}

export async function pinModel(project: string, id: string, m: ModelOverride): Promise<void> {
  await api("PUT", base(project, id), m);
}

/** 'Use default': removes the card's override. */
export async function clearModel(project: string, id: string): Promise<void> {
  await api("DELETE", base(project, id));
}
