import { describe, expect, it } from "vitest";
import { RELEASE_USAGE, releasePath } from "./release-command";

describe("boros release", () => {
  it("sends `boros release now` to the Update now endpoint", () => {
    expect(releasePath(["now"])).toBe("/api/cli/release/now");
  });

  it("sends `boros release major` to the major release endpoint", () => {
    expect(releasePath(["major"])).toBe("/api/cli/release/major");
  });

  it("names no endpoint for anything else, so the usage is printed", () => {
    expect(releasePath([])).toBeNull();
    expect(releasePath(["now", "major"])).toBeNull();
    expect(releasePath(["toString"])).toBeNull();
    expect(releasePath(["patch"])).toBeNull();
    expect(RELEASE_USAGE).toContain("boros release now");
  });
});
