import { relative } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { FOLLOWED_TRUNK_LOOK_EVERY_MS, RUNTIME_OF_THIS_BOROS } from "../../updates/self-updates.ts";
import { chooseFollowedProject, chooseTrunkFollowedWhileServing } from "../followed-project.ts";

function projectThatSays(id: string, said: { readonly selfUpdate?: boolean }): ProjectConfig {
  return ProjectConfigSchema.parse({ id, organization: "acme", repository: `/data/${id}.git`, ...said });
}

const silent = projectThatSays("notes", {});
const declining = projectThatSays("docs", { selfUpdate: false });
const shop = projectThatSays("shop", { selfUpdate: true });
const blog = projectThatSays("blog", { selfUpdate: true });

describe("the project whose trunk this boros follows", () => {
  it.each([
    ["there is no project", []],
    ["no project says anything of it", [silent]],
    ["the only project that speaks of it says false", [silent, declining]],
  ])("is none when %s", (_when, projects) => {
    expect(chooseFollowedProject(projects)).toBeUndefined();
  });

  it("is the only project there is, when it says so", () => {
    expect(chooseFollowedProject([shop])).toBe(shop);
  });

  it("is the one that says true, beside one that says false and one that says nothing", () => {
    expect(chooseFollowedProject([declining, silent, shop])).toBe(shop);
  });

  it("is refused when two say so, and the refusal names both and no other", () => {
    expect(() => chooseFollowedProject([shop, declining, blog])).toThrow(
      new Error(
        "this boros can follow the trunk of one project, and more than one says selfUpdate: shop, blog",
      ),
    );
  });
});

describe("the trunk that a boros that serves is told to follow", () => {
  const given = {
    dataDir: "/data",
    accessFile: "/data/access.yaml",
    projectFiles: ["/docs.json", "/shop.json"],
    policyFile: "/policy.yaml",
    listen: "[::1]:80",
  };

  it("is none when no project says so", () => {
    expect(chooseTrunkFollowedWhileServing(given, [silent, declining])).toBeUndefined();
  });

  it("is the one of the project that says so, with the runtime, the pace and the flags of this boros, and a rehearsal given no other project", () => {
    expect(chooseTrunkFollowedWhileServing(given, [declining, shop])).toEqual({
      project: shop,
      doctorFlags: [
        "--data",
        "/data",
        "--policy",
        "/policy.yaml",
        "--project",
        "/docs.json",
        "--project",
        "/shop.json",
        "--listen",
        "[::1]:80",
      ],
      rehearsalFlags: [
        "--data",
        "/data",
        "--policy",
        "/policy.yaml",
        "--project",
        "/shop.json",
        "--listen",
        "[::1]:80",
      ],
      runtime: RUNTIME_OF_THIS_BOROS,
      everyMs: FOLLOWED_TRUNK_LOOK_EVERY_MS,
    });
  });

  const { folder } = RUNTIME_OF_THIS_BOROS;
  const inside = `${folder}/kept`;
  it.each([
    ["the data folder", { ...given, dataDir: inside }, silent, inside],
    ["the data folder, by a relative path", { ...given, dataDir: relative(".", inside) }, silent, inside],
    ["the data folder, which is that folder itself", { ...given, dataDir: folder }, silent, folder],
    ["the access file", { ...given, accessFile: inside }, silent, inside],
    ["the policy file", { ...given, policyFile: inside }, silent, inside],
    ["a project file", { ...given, projectFiles: ["/docs.json", inside] }, silent, inside],
    ["the repository of any project", given, { ...silent, repository: inside }, inside],
  ])("is refused when an update would replace %s with the folder of boros", (_what, named, other, kept) => {
    expect(() => chooseTrunkFollowedWhileServing(named, [other, shop])).toThrow(
      new Error(
        `this boros cannot follow its own trunk, since each update replaces its folder, ${folder}, and what the installation keeps is there: ${kept}`,
      ),
    );
    expect(chooseTrunkFollowedWhileServing(named, [other])).toBeUndefined();
  });

  it("is refused with the name of everything that is there", () => {
    const both = { ...given, dataDir: inside, policyFile: `${folder}/policy.yaml` };
    expect(() => chooseTrunkFollowedWhileServing(both, [shop])).toThrow(
      `is there: ${inside}, ${folder}/policy.yaml`,
    );
  });

  it("is followed when the installation is beside the folder of boros", () => {
    const beside = { ...given, dataDir: `${folder}-data`, policyFile: undefined };
    expect(chooseTrunkFollowedWhileServing(beside, [shop])).toMatchObject({ project: shop });
  });
});
