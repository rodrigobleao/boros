import { describe, expect, it } from "vitest";
import { AiHealth, AiListView, AiPreviewRequest } from "./ai-list";

describe("AiHealth", () => {
  it("requires the time a rate-limited AI rests until", () => {
    expect(AiHealth.safeParse({ state: "rateLimited" }).success).toBe(false);
    expect(AiHealth.safeParse({ state: "rateLimited", until: "2026-01-01T00:00:00Z" }).success).toBe(true);
  });

  it("rejects a state it does not know", () => {
    expect(AiHealth.safeParse({ state: "broken" }).success).toBe(false);
  });
});

describe("AiPreviewRequest", () => {
  it("names the invalid field of an entry", () => {
    const r = AiPreviewRequest.safeParse({ ais: [{ id: "A b" }] });
    expect(r.success).toBe(false);
    expect(r.error?.issues.some((i) => i.path.join(".") === "ais.0.id")).toBe(true);
  });

  it("rejects an empty list", () => {
    expect(AiPreviewRequest.safeParse({ ais: [] }).success).toBe(false);
  });
});

describe("AiListView", () => {
  it("accepts an empty list view", () => {
    expect(AiListView.safeParse({ entries: [], addable: [] }).success).toBe(true);
  });
});
