import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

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

describe("whether the boros of an installation follows the trunk of a project", () => {
  it("is not said for a project that leaves it out", () => {
    expect(ProjectConfigSchema.parse(shop)).not.toHaveProperty("selfUpdate");
  });

  it.each([[true], [false]])("may be said with %s, and is read as it is written", (selfUpdate) => {
    expect(ProjectConfigSchema.parse({ ...shop, selfUpdate }).selfUpdate).toBe(selfUpdate);
  });

  it.each([["true"], [1], [null], [{ branch: "main" }]])(
    "is refused when it is said with %j",
    (selfUpdate) => {
      expect(ProjectConfigSchema.safeParse({ ...shop, selfUpdate }).success).toBe(false);
    },
  );
});

describe("the files of a project that a program makes", () => {
  it("are none unless the project names them", () => {
    expect(ProjectConfigSchema.parse(shop).generated).toEqual([]);
  });

  it("are paths from the root of the repository, as git reports them", () => {
    const generated = ["pnpm-lock.yaml", "web/package-lock.json", ".yarn/install-state.gz", "a..b/x.lock"];
    expect(ProjectConfigSchema.parse({ ...shop, generated }).generated).toEqual(generated);
  });

  it.each([
    ["an empty path", ""],
    ["a path from the root of the machine", "/srv/shop/pnpm-lock.yaml"],
    ["a path that leaves the repository", "../pnpm-lock.yaml"],
    ["a path that leaves a folder in the middle", "web/../../pnpm-lock.yaml"],
    ["a path that ends in the folder above", "web/.."],
    ["a path longer than a system takes", "a".repeat(1_025)],
  ])("are refused when one is %s", (_what, path) => {
    expect(ProjectConfigSchema.safeParse({ ...shop, generated: [path] }).success).toBe(false);
  });

  it.each([
    [
      "/pnpm-lock.yaml",
      "A file that a program makes is named from the root of the repository, with no / first.",
    ],
    [
      "web/../pnpm-lock.yaml",
      "A file that a program makes is inside the repository: its path has no .. part.",
    ],
  ])("say why %s is refused, and where it is", (path, message) => {
    const issues = ProjectConfigSchema.safeParse({ ...shop, generated: ["ok.lock", path] }).error?.issues;
    expect(issues).toEqual([expect.objectContaining({ message, path: ["generated", 1] })]);
  });

  it("are a few: a longer list is refused", () => {
    const paths = Array.from({ length: 21 }, (_, index) => `lock-${index}.json`);
    expect(ProjectConfigSchema.safeParse({ ...shop, generated: paths.slice(0, 20) }).success).toBe(true);
    expect(ProjectConfigSchema.safeParse({ ...shop, generated: paths }).success).toBe(false);
  });

  it("take a path as long as a system takes", () => {
    expect(ProjectConfigSchema.safeParse({ ...shop, generated: ["a".repeat(1_024)] }).success).toBe(true);
  });
});

describe("a key of a project file that boros does not know", () => {
  it("is refused at the top of the file, and the refusal names it", () => {
    const issues = ProjectConfigSchema.safeParse({ ...shop, codemap: "builtin" }).error?.issues;
    expect(issues).toEqual([
      expect.objectContaining({ code: "unrecognized_keys", keys: ["codemap"], path: [] }),
    ]);
  });

  it.each([["gates"], ["setup"]])("is refused in a gate of %s, and the refusal names it", (list) => {
    const gate = { name: "tests", command: ["run-the-tests"], timeout: 60_000 };
    const issues = ProjectConfigSchema.safeParse({ ...shop, [list]: [gate] }).error?.issues;
    expect(issues).toEqual([
      expect.objectContaining({ code: "unrecognized_keys", keys: ["timeout"], path: [list, 0] }),
    ]);
  });
});

describe("a project file that holds every key boros knows", () => {
  const credentials = ["gh", "auth", "git-credential"];
  const writtenTimes = { timeoutMinutes: 30, startTimeoutMinutes: 90 };
  const everything = {
    ...shop,
    trunk: "develop",
    remote: { url: "https://github.com/acme/shop.git", branch: "main", credentials },
    gates: [{ name: "tests", command: ["run-the-tests"], timeoutMs: 60_000, certain: true, unheld: false }],
    setup: [{ name: "install", command: ["pnpm", "install"], timeoutMs: 120_000, certain: false }],
    generated: ["pnpm-lock.yaml"],
    container: { image: "shop-gates:3", user: "ana", prepare: [["pnpm", "install"]], memoryMb: 512, cpus: 2 },
    environment: { STORE_DIR: "/caches/shop" },
    notices: { url: "https://hooks.acme.test/boros", secretVariable: "SHOP_SECRET", format: "chat" },
    codeMap: "builtin",
    issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
    checks: { repository: "acme/shop", ...writtenTimes, reruns: 1, certain: ["tests"], everyStep: true },
    selfUpdate: true,
  };

  it("is read as it is written", () => {
    expect(ProjectConfigSchema.parse(everything)).toEqual(everything);
  });

  it("keeps the defaults of what it leaves out", () => {
    const fewest = {
      ...shop,
      remote: { url: "https://github.com/acme/shop.git", credentials },
      gates: [{ name: "tests", command: ["run-the-tests"] }],
      setup: [{ name: "install", command: ["pnpm", "install"] }],
      container: { image: "shop-checks:3" },
      notices: { url: "https://hooks.acme.test/boros" },
      checks: { repository: "acme/shop" },
    };
    const defaultTimes = { timeoutMinutes: 60, startTimeoutMinutes: 240 };
    expect(ProjectConfigSchema.parse(fewest)).toEqual({
      ...fewest,
      trunk: "main",
      gates: [
        { name: "tests", command: ["run-the-tests"], timeoutMs: 300_000, certain: false, unheld: false },
      ],
      setup: [{ name: "install", command: ["pnpm", "install"], timeoutMs: 300_000, certain: false }],
      generated: [],
      container: { image: "shop-checks:3", prepare: [] },
      environment: {},
      notices: { url: "https://hooks.acme.test/boros", format: "boros" },
      checks: { repository: "acme/shop", ...defaultTimes, reruns: 2, certain: [], everyStep: false },
    });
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
    ["a label with a letter of another alphabet", { label: "naïve" }],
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
