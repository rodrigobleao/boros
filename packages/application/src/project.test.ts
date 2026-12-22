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

const kept = { url: "https://github.com/acme/shop.git", credentials: ["gh", "auth", "git-credential"] };
const asked = { repository: "acme/shop", label: "boros", authors: ["ana"] };

function withIssues(issues: unknown, rest: object = { remote: kept }) {
  return ProjectConfigSchema.safeParse({ ...shop, ...rest, issues });
}

describe("the issues of a project", () => {
  it("are not there unless the project names them, whatever its remote says", () => {
    expect(ProjectConfigSchema.parse(shop).issues).toBeUndefined();
    expect(withRemote({ url: kept.url }).success).toBe(true);
    expect(withRemote(kept).data?.issues).toBeUndefined();
  });

  it("are a repository of GitHub, a label and the people who may ask for work there", () => {
    expect(withIssues(asked).data?.issues).toEqual(asked);
  });

  it.each([
    ["a repository whose names hold dashes, dots and underscores", { repository: "acme-inc/.shop_web-2.0" }],
    ["a repository with the longest names", { repository: `${"a".repeat(39)}/${"b".repeat(100)}` }],
    ["a label of several words", { label: "boros: do it" }],
    ["a label of one letter", { label: "b" }],
    ["a label of fifty characters", { label: "b".repeat(50) }],
    ["several people", { authors: ["ana", "Rui-2", "a".repeat(39)] }],
    ["twenty people", { authors: Array.from({ length: 20 }, (_, index) => `ana${index}`) }],
  ])("may be %s", (_what, more) => {
    expect(withIssues({ ...asked, ...more }).data?.issues).toEqual({ ...asked, ...more });
  });

  it.each([
    ["a repository with no owner", { repository: "shop" }],
    ["a repository with an empty owner", { repository: "/shop" }],
    ["a repository with an empty name", { repository: "acme/" }],
    ["a repository with a folder under it", { repository: "acme/shop/issues" }],
    ["a repository whose name climbs out", { repository: "acme/.." }],
    ["a repository whose name is the folder itself", { repository: "acme/." }],
    ["a repository whose owner starts with a dash", { repository: "-acme/shop" }],
    ["a repository whose owner ends with a dash", { repository: "acme-/shop" }],
    ["a repository whose owner has two dashes together", { repository: "ac--me/shop" }],
    ["a repository whose owner has a dot", { repository: "ac.me/shop" }],
    ["a repository with a space", { repository: "acme/the shop" }],
    ["a repository with a question in its address", { repository: "acme/shop?state=all" }],
    ["a repository with a mark of a place in its address", { repository: "acme/shop#1" }],
    ["a repository written as an address", { repository: "https://github.com/acme/shop" }],
    ["a repository with a line under it", { repository: "acme/shop\n" }],
    ["a repository longer than GitHub gives", { repository: `${"a".repeat(39)}/${"b".repeat(101)}` }],
    ["an empty label", { label: "" }],
    ["two labels in one", { label: "boros,urgent" }],
    ["a label that starts with a space", { label: " boros" }],
    ["a label that ends with a space", { label: "boros " }],
    ["a label with a letter of another alphabet", { label: "bóros" }],
    ["a label of two lines", { label: "boros\nurgent" }],
    ["a label longer than GitHub takes", { label: "b".repeat(51) }],
    ["nobody who may ask", { authors: [] }],
    ["a name with a space", { authors: ["an a"] }],
    ["the name of a program of GitHub", { authors: ["dependabot[bot]"] }],
    ["a name that starts with a dash", { authors: ["-ana"] }],
    ["a name that ends with a dash", { authors: ["ana-"] }],
    ["a name with two dashes together", { authors: ["an--a"] }],
    ["an empty name", { authors: [""] }],
    ["a name longer than GitHub gives", { authors: ["a".repeat(40)] }],
    ["more people than a list holds", { authors: Array.from({ length: 21 }, (_, index) => `ana${index}`) }],
    ["a key it does not know", { token: "never written here" }],
  ])("are refused with %s", (_what, more) => {
    expect(withIssues({ ...asked, ...more }).success).toBe(false);
  });

  it.each([
    ["no repository", "repository"],
    ["no label", "label"],
    ["nobody who may ask", "authors"],
  ])("are refused with %s", (_what, missing) => {
    const { [missing]: _left, ...rest }: Record<string, unknown> = asked;
    expect(withIssues(rest).success).toBe(false);
  });

  it.each([
    ["names no remote", {}],
    ["names a remote and no program that hands over its secret", { remote: { url: kept.url } }],
  ])("are refused, and the file says why, for a project that %s", (_why, rest) => {
    expect(withIssues(asked, rest).error?.issues).toEqual([
      {
        code: "custom",
        path: ["issues"],
        message:
          "A project that takes issues names the program that hands over its secret, in remote.credentials.",
      },
    ]);
  });
});
