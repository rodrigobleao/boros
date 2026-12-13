import { join } from "node:path";
import { CardModelCostsResponse } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { createApp } from "../server/app";

afterEach(stopHeart);

/** APP-1 is a Ready card with a token budget of 300000; the heart is not started, so it stays Ready. */
async function readyCard() {
  const env = setup({
    respond: (opts) =>
      opts.level === "planner"
        ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
        : report("done"),
  });
  await env.heart.chat(env.heart.head("app").id, "plan");
  const { app } = createApp({
    heart: env.heart,
    settings: env.settings,
    passkeys: { valid: () => true, elevated: () => false } as never,
    uiDist: join(env.root, "no-ui"),
    settingsRepo: env.paths.settingsRepo,
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const card = () => env.backend.cards.get("app/APP-1");
  return { ...env, call, card };
}

describe("a card's model override (UI-45)", () => {
  it("changing the model leaves tokenBudget unchanged", async () => {
    const t = await readyCard();
    expect(t.card()?.tokenBudget).toBe(300000);
    const pin = await t.call("PUT", "/api/cards/app/APP-1/model", {
      runtime: "fake",
      model: "fake",
      effort: "max",
    });
    expect(pin.status).toBe(200);
    expect(t.card()).toMatchObject({
      modelOverride: { runtime: "fake", model: "fake", effort: "max" },
      tokenBudget: 300000,
    });
    const cheaper = await t.call("PUT", "/api/cards/app/APP-1/model", {
      runtime: "fake",
      model: "fake",
      effort: "low",
    });
    expect(cheaper.status).toBe(200);
    expect(t.card()?.tokenBudget).toBe(300000);
    const unpin = await t.call("DELETE", "/api/cards/app/APP-1/model");
    expect(unpin.status).toBe(200);
    expect(t.card()?.modelOverride).toBeUndefined();
    expect(t.card()?.tokenBudget).toBe(300000);
  });

  it("serves each catalogue model's quota rates with the card's default to compare with", async () => {
    const t = await readyCard();
    const res = await t.call("GET", "/api/cards/app/APP-1/model/costs");
    expect(res.status).toBe(200);
    const costs = CardModelCostsResponse.parse(res.body);
    expect(costs.days).toBe(30);
    expect(costs.models).toEqual([
      { runtime: "fake", model: "fake", ledgerUsdPer1k: null, estimateUsdPer1k: null },
    ]);
    expect((await t.call("GET", "/api/cards/app/APP-9/model/costs")).status).toBe(404);
  });
});
