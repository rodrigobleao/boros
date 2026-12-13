import {
  CardModelCostsResponse,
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

export async function loadModelCosts(project: string, id: string): Promise<CardModelCostsResponse> {
  return CardModelCostsResponse.parse(await api("GET", `${base(project, id)}/costs`));
}

/** A model's quota use against the card's default: measured from the ledger, or an estimate from list prices. */
export type RelativeCost = { ratio: number; source: "ledger" | "estimate" };

/**
 * How much of the quota windows a choice uses against the card's default model, per token: from the ledger when it has
 * priced calls of both models, else from list prices as an estimate; null when neither can say or there is no default.
 */
export function relativeCost(
  costs: CardModelCostsResponse | undefined,
  choice: ModelOverride,
): RelativeCost | null {
  const ref = costs?.reference;
  if (!costs || !ref) return null;
  const rate = (runtime: string, model: string) =>
    costs.models.find((m) => m.runtime === runtime && m.model === model);
  const mine = rate(choice.runtime, choice.model);
  const theirs = rate(ref.runtime, ref.model);
  if (!mine || !theirs) return null;
  if (mine.ledgerUsdPer1k !== null && theirs.ledgerUsdPer1k !== null && theirs.ledgerUsdPer1k > 0)
    return { ratio: mine.ledgerUsdPer1k / theirs.ledgerUsdPer1k, source: "ledger" };
  if (mine.estimateUsdPer1k !== null && theirs.estimateUsdPer1k !== null && theirs.estimateUsdPer1k > 0)
    return { ratio: mine.estimateUsdPer1k / theirs.estimateUsdPer1k, source: "estimate" };
  return null;
}

/** `2x`, `0.5x`, `1.3x`, `12x`: one decimal below 10, none above. */
function times(ratio: number): string {
  return ratio >= 10 ? `${Math.round(ratio)}x` : `${Number(ratio.toFixed(ratio < 0.1 ? 2 : 1))}x`;
}

/** The label of the card's default model, from the catalogue; its id when the catalogue does not list it. */
export function referenceLabel(
  costs: CardModelCostsResponse | undefined,
  catalogue: ModelCatalogueResponse | undefined,
): string | null {
  const ref = costs?.reference;
  if (!ref) return null;
  const ai = catalogue?.ais.find((a) => a.runtime === ref.runtime);
  return ai?.models.find((m) => m.id === ref.model)?.label ?? ref.model;
}

/**
 * The cost line of a dropdown entry: `about 2x the window use of Opus 5.5`, prefixed `estimate:` when it comes from
 * list prices; null when nothing is known.
 */
export function costText(cost: RelativeCost | null, reference: string | null): string | null {
  if (!cost || reference === null) return null;
  const text =
    Math.abs(cost.ratio - 1) < 0.05
      ? `about the window use of ${reference}`
      : `about ${times(cost.ratio)} the window use of ${reference}`;
  return cost.source === "estimate" ? `estimate: ${text}` : text;
}
