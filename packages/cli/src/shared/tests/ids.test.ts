import { EffectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DERIVED_ID_CHARS, IDS } from "../ids.ts";

describe("the ids of boros", () => {
  it("give a text the same id every time, an id that the kernel takes, and another text another id", () => {
    const text = JSON.stringify(["acme", "shop", "books"]);
    const id = IDS.of(text);

    expect(IDS.of(text)).toBe(id);
    expect(EffectIdSchema.parse(id)).toBe(id);
    expect(id).toHaveLength(DERIVED_ID_CHARS);
    expect(IDS.of(JSON.stringify(["acme", "shop", "maps"]))).not.toBe(id);
  });

  it("give a new id at each call, one that the kernel takes", () => {
    const id = IDS.next();
    expect(EffectIdSchema.parse(id)).toBe(id);
    expect(IDS.next()).not.toBe(id);
  });
});
