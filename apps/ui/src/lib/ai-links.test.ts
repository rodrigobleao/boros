import { describe, expect, it } from "vitest";
import { AI_PATH, hashOpensAiPage, isAiSection } from "./ai-links";

describe("AI page links", () => {
  it("lives at /ai", () => {
    expect(AI_PATH).toBe("/ai");
  });

  it("resolves a link or saved state naming an old AI section to the AI page", () => {
    for (const id of ["ai", "runtimes", "models", "roles", "ais", "ai-list", "routing"])
      expect(isAiSection(id)).toBe(true);
    for (const hash of ["#ai", "#runtimes", "#models", "#roles", "#ais", "#ai-list", "#routing"])
      expect(hashOpensAiPage(hash)).toBe(true);
  });

  it("leaves the other Settings sections and an empty hash in Settings", () => {
    expect(isAiSection("feast")).toBe(false);
    expect(hashOpensAiPage("#feast")).toBe(false);
    expect(hashOpensAiPage("")).toBe(false);
  });
});
