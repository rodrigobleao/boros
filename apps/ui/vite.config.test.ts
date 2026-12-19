import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { manifest } from "./vite.config";

describe("the manifest", () => {
  it("has a New idea shortcut that opens idea capture", () => {
    expect(manifest.shortcuts).toEqual([expect.objectContaining({ name: "New idea", url: "/idea" })]);
  });

  it("points the New idea shortcut at the route of the capture page", () => {
    const [shortcut] = manifest.shortcuts;
    const routes = readFileSync(new URL("./src/main.tsx", import.meta.url), "utf8");
    expect(routes).toContain(`path: "${shortcut?.url}", component: IdeaCapturePage`);
  });
});
