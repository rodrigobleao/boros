import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };

function withRemote(remote: unknown) {
  return ProjectConfigSchema.safeParse({ ...shop, remote });
}

describe("the remote of a project", () => {
  it("is not there unless the project names one", () => {
    expect(ProjectConfigSchema.parse(shop).remote).toBeUndefined();
  });

  it.each([
    ["over HTTPS", "https://github.com/acme/shop.git"],
    ["over SSH, written as an address", "ssh://git@github.com/acme/shop.git"],
    ["over SSH, the short way", "git@github.com:acme/shop.git"],
    ["in a folder of this machine", "/srv/git/shop.git"],
    ["in a folder of this machine, written as an address", "file:///srv/git/shop.git"],
  ])("may be %s", (_how, url) => {
    expect(withRemote({ url }).data?.remote).toEqual({ url });
  });

  it.each([
    ["names a program for git to run", "ext::sh -c 'touch /tmp/owned'"],
    ["would be read as an option", "--upload-pack=touch /tmp/owned"],
    ["carries a name before the host", "https://someone@github.com/acme/shop.git"],
    ["carries a secret", "https://someone:secret@github.com/acme/shop.git"],
    ["travels in clear text", "http://github.com/acme/shop.git"],
    ["is a folder that depends on where boros runs", "shop.git"],
    ["holds a space", "https://github.com/acme/the shop.git"],
    ["is empty", ""],
  ])("is refused when its address %s", (_why, url) => {
    expect(withRemote({ url }).success).toBe(false);
  });

  it("takes the branch that is the trunk there, and the program that hands over its secret", () => {
    const remote = {
      url: "https://github.com/acme/shop.git",
      branch: "release/2.x",
      credentials: ["gh", "auth", "git-credential"],
    };
    expect(withRemote(remote).data?.remote).toEqual(remote);
  });

  it.each([
    ["a branch that would be read as an option", { branch: "--force" }],
    ["a branch with a space", { branch: "my branch" }],
    ["an empty branch", { branch: "" }],
    ["a program with no words", { credentials: [] }],
    ["a key it does not know", { token: "never written here" }],
  ])("is refused with %s", (_what, more) => {
    expect(withRemote({ url: "https://github.com/acme/shop.git", ...more }).success).toBe(false);
  });
});

describe("the map of a project", () => {
  it("is not asked for unless the project says so", () => {
    expect(ProjectConfigSchema.parse(shop).codeMap).toBeUndefined();
  });

  it("may be the one that boros makes by itself", () => {
    expect(ProjectConfigSchema.parse({ ...shop, codeMap: "builtin" }).codeMap).toBe("builtin");
  });

  it.each([
    ["a map that boros does not know", "graphify"],
    ["a name written another way", "Builtin"],
    ["no name", ""],
    ["a yes", true],
    ["settings of its own", { kind: "builtin" }],
  ])("is refused when the project asks for %s", (_what, codeMap) => {
    expect(ProjectConfigSchema.safeParse({ ...shop, codeMap }).success).toBe(false);
  });
});
