import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { method: string; path: string; body?: unknown }[] = [];
const replies = new Map<string, unknown>();
vi.mock("./api", () => ({
  api: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, ...(body === undefined ? {} : { body }) });
    return replies.get(`${method} ${path}`);
  },
}));

const {
  aiChoices,
  clearModel,
  costText,
  inUseText,
  isInUse,
  loadCardModel,
  loadCatalogue,
  loadModelCosts,
  modelChip,
  pinModel,
  referenceLabel,
  relativeCost,
  sameChoice,
} = await import("./bite-model");

beforeEach(() => {
  calls.length = 0;
  replies.clear();
});

describe("the Bite model choices", () => {
  it("lists each model with each effort of an AI that takes them", () => {
    const rows = aiChoices({
      runtime: "claude",
      models: [{ id: "opus", label: "Opus" }],
      efforts: ["low", "high"],
    });
    expect(rows.map((r) => r.value)).toEqual([
      { runtime: "claude", model: "opus", effort: "low" },
      { runtime: "claude", model: "opus", effort: "high" },
    ]);
  });

  it("lists a model once, without effort, for an AI that takes none", () => {
    const rows = aiChoices({ runtime: "codex", models: [{ id: "gpt", label: "GPT" }], efforts: [] });
    expect(rows).toEqual([{ value: { runtime: "codex", model: "gpt" }, label: "GPT" }]);
  });

  it("loads every enabled AI with its models, grouped by AI", async () => {
    replies.set("GET /api/models", {
      ais: [
        { runtime: "claude", models: [{ id: "opus", label: "Opus" }], efforts: ["high"] },
        { runtime: "codex", models: [{ id: "gpt", label: "GPT" }], efforts: [] },
      ],
    });
    const catalogue = await loadCatalogue();
    expect(catalogue.ais.map((a) => a.runtime)).toEqual(["claude", "codex"]);
  });

  it("tells the entry in use from the others", () => {
    const a = { runtime: "claude", model: "opus", effort: "high" } as const;
    expect(sameChoice(a, { ...a })).toBe(true);
    expect(sameChoice(a, { runtime: "claude", model: "opus" })).toBe(false);
    expect(isInUse(a, { ...a })).toBe(true);
    expect(isInUse(a, { runtime: "claude", model: "opus", effort: "low" })).toBe(false);
  });

  it("marks the entry the heart resolves as in use, or default without an override", async () => {
    replies.set("GET /api/cards/boros/UI-1/model", { inUse: "default" });
    const none = (await loadCardModel("boros", "UI-1")).inUse;
    expect(inUseText(none)).toBe("default");
    expect(isInUse(none, { runtime: "claude", model: "opus" })).toBe(false);
    replies.set("GET /api/cards/boros/UI-1/model", {
      inUse: { runtime: "claude", model: "opus", effort: "high" },
    });
    const pinned = (await loadCardModel("boros", "UI-1")).inUse;
    expect(inUseText(pinned)).toBe("claude · opus · high");
  });
});

describe("the card's model override", () => {
  it("stores the selected model on the card", async () => {
    await pinModel("boros", "UI-1", { runtime: "claude", model: "opus", effort: "high" });
    expect(calls).toEqual([
      {
        method: "PUT",
        path: "/api/cards/boros/UI-1/model",
        body: { runtime: "claude", model: "opus", effort: "high" },
      },
    ]);
  });

  it("removes the override on 'Use default'", async () => {
    await clearModel("boros", "UI-1");
    expect(calls).toEqual([{ method: "DELETE", path: "/api/cards/boros/UI-1/model" }]);
  });

  it("shows the override as a chip, and no chip without one", () => {
    expect(modelChip({})).toBeNull();
    expect(modelChip({ modelOverride: { runtime: "claude", model: "opus", effort: "high" } })).toBe(
      "claude · opus · high",
    );
  });
});

describe("each entry's relative quota cost", () => {
  const rate = (model: string, ledger: number | null, estimate: number | null) => ({
    runtime: "claude" as const,
    model,
    ledgerUsdPer1k: ledger,
    estimateUsdPer1k: estimate,
  });
  const costs = {
    reference: { runtime: "claude" as const, model: "opus" },
    days: 30,
    models: [
      rate("opus", 0.5, 0.4),
      rate("fable", 1, 0.8),
      rate("haiku", null, 0.1),
      rate("mystery", null, null),
    ],
  };
  const catalogue = {
    ais: [
      {
        runtime: "claude" as const,
        models: [
          { id: "opus", label: "Opus" },
          { id: "fable", label: "Fable" },
        ],
        efforts: [],
      },
    ],
  };
  const text = (model: string, effort?: "high") =>
    costText(
      relativeCost(costs, { runtime: "claude", model, ...(effort ? { effort } : {}) }),
      referenceLabel(costs, catalogue),
    );

  it("loads the card's model costs from the heart", async () => {
    replies.set("GET /api/cards/boros/UI-1/model/costs", costs);
    expect(await loadModelCosts("boros", "UI-1")).toEqual(costs);
  });

  it("shows the ledger's cost against the card's default when both models have data", () => {
    expect(relativeCost(costs, { runtime: "claude", model: "fable" })).toEqual({
      ratio: 2,
      source: "ledger",
    });
    expect(text("fable")).toBe("about 2x the window use of Opus");
    expect(text("fable", "high")).toBe("about 2x the window use of Opus");
    expect(text("opus")).toBe("about the window use of Opus");
  });

  it("labels the list-price ratio as an estimate when the ledger has no data for the model", () => {
    expect(relativeCost(costs, { runtime: "claude", model: "haiku" })).toEqual({
      ratio: 0.25,
      source: "estimate",
    });
    expect(text("haiku")).toBe("estimate: about 0.3x the window use of Opus");
  });

  it("shows no cost when neither the ledger nor the price table knows the model, or the card has no default", () => {
    expect(text("mystery")).toBeNull();
    expect(text("unlisted")).toBeNull();
    expect(relativeCost({ ...costs, reference: null }, { runtime: "claude", model: "fable" })).toBeNull();
    expect(relativeCost(undefined, { runtime: "claude", model: "fable" })).toBeNull();
  });
});
