import { describe, expect, it } from "vitest";
import { AI_PATH, consumeSavedAiPage, hashOpensAiPage, isAiSection } from "./ai-links";

describe("AI page links", () => {
  it("ignores malformed fragments and accepts encoded AI links", () => {
    for (const hash of ["#%", "#%GG", "#%E0%A4"]) expect(hashOpensAiPage(hash)).toBe(false);
    expect(hashOpensAiPage("#%61i")).toBe(true);
  });

  it("lives at /ai", () => {
    expect(AI_PATH).toBe("/ai");
  });

  it("resolves a link or saved state naming an old AI section to the AI page", () => {
    for (const id of ["ai", "runtimes", "models", "roles", "ais", "ai-list", "routing"])
      expect(isAiSection(id)).toBe(true);
    for (const hash of ["#ai", "#runtimes", "#models", "#roles", "#ais", "#ai-list", "#routing"])
      expect(hashOpensAiPage(hash)).toBe(true);
  });

  it("opens /ai once for each saved AI section and preserves other sections", () => {
    for (const id of ["ai", "runtimes", "models", "roles", "ais", "ai-list", "routing"]) {
      let value = JSON.stringify([id, "feast"]);
      const storage = () => ({
        getItem: () => value,
        setItem: (_key: string, next: string) => {
          value = next;
        },
      });
      expect(consumeSavedAiPage(storage)).toBe("/ai");
      expect(JSON.parse(value)).toEqual(["feast"]);
      expect(consumeSavedAiPage(storage)).toBeNull();
    }
  });

  it("opens /ai only once when saved sections are readable but writes fail", () => {
    const storage = () => ({
      getItem: () => JSON.stringify(["routing", "feast"]),
      setItem: () => {
        throw new Error("Storage is read-only");
      },
    });
    expect(consumeSavedAiPage(storage)).toBe("/ai");
    expect(consumeSavedAiPage(storage)).toBeNull();
  });

  it("leaves the other Settings sections and an empty hash in Settings", () => {
    expect(isAiSection("feast")).toBe(false);
    expect(hashOpensAiPage("#feast")).toBe(false);
    expect(hashOpensAiPage("")).toBe(false);
  });
});
