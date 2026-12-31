import { describe, expect, it } from "vitest";
import { settingsFrom } from "../settings.ts";

const knownPlaces = { places: { "/caches/pnpm": "/" }, recordOfPlaces: {} };

describe("the known places of the folders opened to write", () => {
  it.each([
    ["in the policy", { knownPlaces }],
    ["in its isolation", { isolation: { knownPlaces } }],
  ])("are no key of the policy file: they are refused %s as any unknown key", (_where, content) => {
    expect(() => settingsFrom(content)).toThrow(/unrecognized_keys[\s\S]*knownPlaces/);
  });
});
