import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { directoryOf, TEST_PROJECT } from "../../testing/projects.ts";
import { outlineOf, outlinesOf, ProjectOutlineSchema } from "../outline.ts";

/** A project that names everything a project may name, with a secret-bearing part in each place where one fits. */
const FULL = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
  trunk: "trunk",
  remote: {
    url: "https://forge.example/acme/blog.git",
    branch: "released",
    credentials: ["/opt/secrets/hand-over", "--for", "git"],
  },
  gates: [
    { name: "tests", command: ["/opt/tools/run-the-tests"] },
    { name: "lint", command: ["lint"], certain: true },
  ],
  setup: [{ name: "install", command: ["/opt/tools/install"] }],
  container: { image: "registry.example/acme/gates:1", user: "builder" },
  environment: { CACHE: "/var/cache/acme" },
  notices: { url: "https://chat.example/hooks/T0PS3CR3T", secretVariable: "NOTICE_KEY" },
  codeMap: "builtin",
  issues: { repository: "acme/blog", label: "boros", authors: ["ana-writes"] },
  checks: { repository: "acme/blog-checks", certain: ["lint"] },
  pullRequests: { repository: "acme/blog-records" },
  improve: { perDay: 2, open: 3 },
});

/** A project that names only what a project must, and one gate. */
const BARE = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  gates: [{ name: "tests", command: ["run-the-tests"] }],
});

describe("the outline of a project", () => {
  it("says what a screen draws with, part by part", () => {
    expect(outlineOf(FULL)).toEqual({
      id: "blog",
      organization: "acme",
      trunk: "trunk",
      followsRemote: true,
      gates: ["tests", "lint"],
      issues: { repository: "acme/blog", label: "boros" },
      checks: { repository: "acme/blog-checks" },
      pullRequests: { repository: "acme/blog-records" },
      improve: { perDay: 2, open: 3, at: "07:00", zone: "UTC" },
      notices: true,
    });
  });

  it("holds no folder, no command, no variable, no address that takes a secret and no name of a person", () => {
    const shown = JSON.stringify(outlineOf(FULL));
    for (const kept of [
      "/repositories",
      "forge.example",
      "released",
      "/opt/",
      "registry.example",
      "builder",
      "/var/cache",
      "T0PS3CR3T",
      "NOTICE_KEY",
      "builtin",
      "ana-writes",
    ]) {
      expect(shown).not.toContain(kept);
    }
  });

  it("leaves out what a project does not name, and says that it follows no remote and tells nobody", () => {
    expect(outlineOf(BARE)).toStrictEqual({
      id: "shop",
      organization: "acme",
      trunk: "main",
      followsRemote: false,
      gates: ["tests"],
      notices: false,
    });
  });

  it("is what its schema describes, and the schema takes nothing else of a project", () => {
    expect(ProjectOutlineSchema.parse(outlineOf(FULL))).toEqual(outlineOf(FULL));
    expect(
      ProjectOutlineSchema.parse({ ...outlineOf(TEST_PROJECT), repository: "/repositories/shop.git" }),
    ).toEqual(outlineOf(TEST_PROJECT));
    expect(
      ProjectOutlineSchema.safeParse({ ...outlineOf(FULL), issues: { repository: "acme/blog" } }).success,
    ).toBe(false);
  });

  it("is given for every project that this boros works on, in the order it was given them", () => {
    const outlines = outlinesOf({ projects: directoryOf(FULL, TEST_PROJECT) });
    expect(outlines).toEqual([outlineOf(FULL), outlineOf(TEST_PROJECT)]);
  });
});
