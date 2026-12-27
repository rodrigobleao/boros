import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";
import { TEST_PROJECT } from "./testing/fakes.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };

describe("a project file that names checks at its remote", () => {
  it("has an hour for them, two more runs of a check that was not judged and no check that is certain, unless it says otherwise", () => {
    const plain = ProjectConfigSchema.parse({ ...TEST_PROJECT, remote, checks: { repository: "acme/shop" } });
    expect(plain.checks).toEqual({
      repository: "acme/shop",
      timeoutMinutes: 60,
      reruns: 2,
      certain: [],
      everyStep: false,
    });
    const never = { ...TEST_PROJECT, remote, checks: { repository: "acme/shop", reruns: 0 } };
    expect(ProjectConfigSchema.parse(never).checks?.reruns).toBe(0);
    const most = { ...TEST_PROJECT, remote, checks: { repository: "acme/shop", reruns: 5 } };
    expect(ProjectConfigSchema.parse(most).checks?.reruns).toBe(5);
  });

  it.each([true, false])("asks for them after every step as it says: %s", (everyStep) => {
    const said = { ...TEST_PROJECT, remote, checks: { repository: "acme/shop", everyStep } };
    expect(ProjectConfigSchema.parse(said).checks?.everyStep).toBe(everyStep);
  });

  it("says what is missing when it names no program that hands over the secret", () => {
    const bare = { ...TEST_PROJECT, remote: { url: remote.url }, checks: { repository: "acme/shop" } };
    expect(ProjectConfigSchema.safeParse(bare).error?.issues).toEqual([
      {
        code: "custom",
        path: ["checks"],
        message:
          "A project with checks at its remote names the program that hands over its secret, in remote.credentials.",
      },
    ]);
  });

  it.each([
    [
      "no program that hands over the secret",
      { remote: { url: remote.url }, checks: { repository: "acme/shop" } },
    ],
    ["no remote at all", { checks: { repository: "acme/shop" } }],
    ["a repository that is no repository of GitHub", { remote, checks: { repository: "shop" } }],
    ["no time at all", { remote, checks: { repository: "acme/shop", timeoutMinutes: 0 } }],
    ["more than four hours", { remote, checks: { repository: "acme/shop", timeoutMinutes: 241 } }],
    ["fewer runs than none", { remote, checks: { repository: "acme/shop", reruns: -1 } }],
    ["more than five more runs", { remote, checks: { repository: "acme/shop", reruns: 6 } }],
    ["a part of a run", { remote, checks: { repository: "acme/shop", reruns: 1.5 } }],
    [
      "a word for whether to ask after every step",
      { remote, checks: { repository: "acme/shop", everyStep: "yes" } },
    ],
    ["a key it does not know", { remote, checks: { repository: "acme/shop", branch: "main" } }],
  ])("is refused with %s", (_what, more) => {
    expect(ProjectConfigSchema.safeParse({ ...TEST_PROJECT, ...more }).success).toBe(false);
  });
});
