import { describe, expect, it } from "vitest";
import { manifest } from "./vite.config";

describe("the manifest", () => {
  it("has a New idea shortcut that opens idea capture", () => {
    expect(manifest.shortcuts).toEqual([expect.objectContaining({ name: "New idea", url: "/idea" })]);
  });
});
