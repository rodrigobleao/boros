import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };

function withTrunk(trunk: unknown) {
  return ProjectConfigSchema.safeParse({ ...shop, trunk });
}

describe("the trunk of a project", () => {
  it("is main unless the project names another", () => {
    expect(ProjectConfigSchema.parse(shop).trunk).toBe("main");
  });

  it.each([
    ["a plain name", "develop"],
    ["a name with a folder and a dot", "release/1.x"],
    ["a name as long as a branch name may be", "t".repeat(200)],
  ])("may be %s", (_what, trunk) => {
    expect(withTrunk(trunk).data?.trunk).toBe(trunk);
  });

  it.each([
    ["holds a space", "my trunk"],
    ["starts with a dash, which git would read as an option", "-main"],
    ["is empty", ""],
    ["is longer than a branch name may be", "t".repeat(201)],
  ])("is refused when its name %s", (_why, trunk) => {
    expect(withTrunk(trunk).success).toBe(false);
  });
});
