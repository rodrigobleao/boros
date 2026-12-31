import { describe, expect, it } from "vitest";
import { doPathsOverlap } from "../path-names.ts";
import { IsolationSchema, isolationSchemaOnMachine } from "../run-contract.ts";

describe("two paths", () => {
  it("overlap when they are the same, or one holds the other", () => {
    expect(doPathsOverlap("/home/ana/.nvm", "/home/ana/.nvm")).toBe(true);
    expect(doPathsOverlap("/home/ana/.nvm", "/home/ana/.nvm/versions")).toBe(true);
    expect(doPathsOverlap("/home/ana/.nvm/versions", "/home/ana/.nvm")).toBe(true);
    expect(doPathsOverlap("/home/ana/.nvm/", "/home/ana/.nvm")).toBe(true);
    expect(doPathsOverlap("/home/ana/.nvm", "/home/ana/.nvm//")).toBe(true);
  });

  it("do not overlap because one name starts with the other", () => {
    expect(doPathsOverlap("/home/ana/.nvm", "/home/ana/.nvmrc")).toBe(false);
    expect(doPathsOverlap("/home/ana", "/home/anabel")).toBe(false);
    expect(doPathsOverlap("/home/ana/.nvm", "/home/ana/.ssh")).toBe(false);
  });
});

describe("what a run may read outside its workspace", () => {
  const denied = ["/home/ana/.ssh", "/home/ana/.config/gh"];
  const reading = (readablePaths: string[]) =>
    IsolationSchema.safeParse({ readablePaths, deniedReadPaths: denied });

  it("is nothing unless something opens it", () => {
    expect(IsolationSchema.parse({}).readablePaths).toEqual([]);
  });

  it("may be a folder that touches nothing that is denied", () => {
    expect(reading(["/home/ana/.nvm/versions/node/v24.5.0", "/opt/tools"]).success).toBe(true);
  });

  it("may not be a denied path, lie in one, or hold one: opening it would open the denied one", () => {
    for (const path of ["/home/ana/.ssh", "/home/ana/.ssh/keys", "/home/ana/.config", "/home/ana", "/"]) {
      const result = reading(["/opt/tools", path]);
      expect(result.success, path).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({
        path: ["readablePaths"],
        message: "A path that a run may read holds, or lies in, one that no run may read.",
      });
    }
  });
});

describe("what a policy may open to write", () => {
  const writing = (writablePaths: string[], closed: object) =>
    IsolationSchema.safeParse({ writablePaths, ...closed });
  const saidOfWriting = (writablePaths: string[], closed: object) =>
    writing(writablePaths, closed).error?.issues.map(({ path, message }) => [path.join("."), message]);

  it.each([
    ["deniedReadPaths", "read"],
    ["protectedPaths", "write"],
  ])("may not be a path of %s, hold one or lie in one, and the message names both", (key, verb) => {
    const closed = { [key]: ["/opt/other", "/srv/keys/shop"] };
    for (const path of ["/srv/keys/shop", "/srv/keys/shop/", "/srv/keys/shop/old", "/srv/keys", "/srv"])
      expect(saidOfWriting(["/cache", path], closed), path).toEqual([
        [
          "writablePaths",
          `${path} cannot be opened to write: it is, holds or lies in /srv/keys/shop, which no run may ${verb}.`,
        ],
      ]);
  });

  it("may be a folder beside them, also when one name only begins like the other", () => {
    const closed = { deniedReadPaths: ["/a/cache"], protectedPaths: ["/a/kept-2"] };
    expect(writing(["/a/cache-2", "/a/kept", "/a/cach", "/b/a/cache"], closed).success).toBe(true);
  });

  it("is judged by the folder that a name says, however it is spelled", () => {
    const closed = { deniedReadPaths: ["/srv//keys/"], protectedPaths: ["~/kept"] };
    expect(saidOfWriting(["/srv/cache/../keys", "/srv/./keys/old", "~/kept/old"], closed)).toEqual([
      [
        "writablePaths",
        "/srv/cache/../keys cannot be opened to write: it is, holds or lies in /srv//keys/, which no run may read.",
      ],
      [
        "writablePaths",
        "/srv/./keys/old cannot be opened to write: it is, holds or lies in /srv//keys/, which no run may read.",
      ],
      [
        "writablePaths",
        "~/kept/old cannot be opened to write: it is, holds or lies in ~/kept, which no run may write.",
      ],
    ]);
  });

  it("may not be the home, which is known by its tilde before any machine is", () => {
    expect(saidOfWriting(["~"], {})).toEqual([
      ["writablePaths", "~ cannot be opened to write: it is, or holds, the home of the user, ~."],
    ]);
    expect(writing(["~/.cache", "/home/ana"], {}).success).toBe(true);
  });

  it("is refused as a fault of the paths to write, which the fault can show", () => {
    const writablePaths = ["/cache", "/srv"];
    const written = { writablePaths, deniedReadPaths: ["/srv/keys"] };
    expect(IsolationSchema.safeParse(written, { reportInput: true }).error?.issues).toEqual([
      {
        code: "custom",
        path: ["writablePaths"],
        input: writablePaths,
        message: "/srv cannot be opened to write: it is, holds or lies in /srv/keys, which no run may read.",
      },
    ]);
  });

  it("is refused in the same reading as what is wrong to read", () => {
    const wrong = { deniedReadPaths: ["/srv/keys"], readablePaths: ["/srv"] };
    expect(saidOfWriting(["/srv/keys"], wrong)?.map(([key]) => key)).toEqual([
      "readablePaths",
      "writablePaths",
    ]);
  });
});

describe("what a policy may open to write on a machine", () => {
  const onMachine = isolationSchemaOnMachine({
    home: "/home/ana/",
    foldersRelativePathsStartIn: ["/home/ana/project", "/data/workspaces/any"],
    repositories: ["/repositories/shop.git", "/home/ana/blog.git"],
  });
  const saidOnMachine = (writablePaths: string[], closed: object = {}) =>
    onMachine.safeParse({ writablePaths, ...closed }).error?.issues.map(({ message }) => message);

  it("may not be the home of the user nor hold it, under any spelling of it", () => {
    for (const path of ["/home/ana", "/home/ana/", "~", "~/", "/home/ana/.cache/..", "/home", "/"])
      expect(saidOnMachine([path], { deniedReadPaths: ["/home/ana/.ssh"] }), path).toEqual([
        `${path} cannot be opened to write: it is, or holds, the home of the user, /home/ana/.`,
      ]);
  });

  it("may be a folder inside the home, or beside it with a name that begins like it", () => {
    const beside = ["/home/ana/.cache", "~/.pnpm", "/home/ana-2", "/home/an", "/tmp/not-there"];
    expect(onMachine.parse({ writablePaths: beside }).writablePaths).toEqual(beside);
  });

  it("may not open a denied path of the home that either of them names by a tilde", () => {
    expect(saidOnMachine(["~/.config"], { deniedReadPaths: ["/home/ana/.config/gh"] })).toEqual([
      "~/.config cannot be opened to write: it is, holds or lies in /home/ana/.config/gh, which no run may read.",
    ]);
    expect(saidOnMachine(["/home/ana/keys"], { deniedReadPaths: ["~/keys"] })).toEqual([
      "/home/ana/keys cannot be opened to write: it is, holds or lies in ~/keys, which no run may read.",
    ]);
  });

  it("may not open the home or a closed path by a name that starts in a folder of the machine", () => {
    const closed = { deniedReadPaths: ["/home/ana/.ssh", "/data/boros.db", "secrets"] };
    for (const path of ["..", "../", "../..", "cache/../.."])
      expect(saidOnMachine([path], closed), path).toEqual([
        `${path} cannot be opened to write: it is, or holds, the home of the user, /home/ana/.`,
      ]);
    for (const [path, shut] of [
      ["../../ana/.ssh", "/home/ana/.ssh"],
      ["../../boros.db", "/data/boros.db"],
      ["/home/ana/project/secrets/old", "secrets"],
      ["./secrets", "secrets"],
    ] as const)
      expect(saidOnMachine([path], closed), path).toEqual([
        `${path} cannot be opened to write: it is, holds or lies in ${shut}, which no run may read.`,
      ]);
  });

  it("may be a folder by a name that starts in a folder of the machine and opens nothing closed", () => {
    const beside = ["cache", "../.cache", "secrets-2"];
    const written = { writablePaths: beside, deniedReadPaths: ["secrets-3", "/home/ana/.ssh"] };
    expect(onMachine.parse(written).writablePaths).toEqual(beside);
    expect(onMachine.parse({ writablePaths: ["."] }).writablePaths).toEqual(["."]);
  });

  it("may not open a repository of the machine, and none of them is listed among the paths of the policy", () => {
    expect(saidOnMachine(["~/blog.git/hooks"])).toEqual([
      "~/blog.git/hooks cannot be opened to write: it is, holds or lies in /home/ana/blog.git, which no run may write.",
    ]);
    expect(onMachine.parse({ protectedPaths: ["/srv/kept"] }).protectedPaths).toEqual(["/srv/kept"]);
  });
});

describe("what a policy may open to write where the links of a machine lead", () => {
  const places = new Map<string, string | null>([
    ["/links/ssh", "/home/ana/.ssh/old"],
    ["/links/root", "/"],
    ["/links/homes", "/real/homes/"],
    ["/links/circle", null],
    ["/project/links/shop", "/real/shop.git"],
    ["/home/ana", "/real/homes/ana"],
    ["/repositories/shop.git", "/real/shop.git"],
    ["/srv/kept", "/caches/kept"],
    ["/links/config", "/srv/config"],
    ["/srv/config/keys", "/far/keys"],
  ]);
  const machine = {
    home: "/home/ana",
    foldersRelativePathsStartIn: ["/project"],
    repositories: ["/repositories/shop.git"],
  };
  const closed = { deniedReadPaths: ["/home/ana/.ssh", "/srv/config/keys"], protectedPaths: ["/srv/kept"] };
  const placeOf = (name: string) => {
    if (!name.startsWith("/")) throw new Error(`The place of ${name} was asked, which is no whole name.`);
    const place = places.get(name);
    return place === undefined ? name : place;
  };
  const saidWhereLinksLead = (path: string) =>
    isolationSchemaOnMachine({ ...machine, placeOf })
      .safeParse({ writablePaths: [path], ...closed })
      .error?.issues.map(({ message }) => message);

  it.each([
    ["/links/ssh", "holds or lies in /home/ana/.ssh, which no run may read"],
    ["/links/config", "holds or lies in /srv/config/keys, which no run may read"],
    ["/links/root", "or holds, the home of the user, /home/ana"],
    ["/links/homes", "or holds, the home of the user, /home/ana"],
    ["/real/homes", "or holds, the home of the user, /home/ana"],
    ["links/shop", "holds or lies in /repositories/shop.git, which no run may write"],
    ["/real/shop.git", "holds or lies in /repositories/shop.git, which no run may write"],
    ["/caches", "holds or lies in /srv/kept, which no run may write"],
  ])("may not be %s, whose place or that of what is closed would open it", (path, why) => {
    expect(saidWhereLinksLead(path)).toEqual([
      `${path} cannot be opened to write: where links lead, it is, ${why}.`,
    ]);
    const byNameAlone = isolationSchemaOnMachine(machine).safeParse({ writablePaths: [path], ...closed });
    expect(byNameAlone.success).toBe(true);
  });

  it("is told by its name alone when that is enough", () => {
    expect(saidWhereLinksLead("/home/ana/.ssh")).toEqual([
      "/home/ana/.ssh cannot be opened to write: it is, holds or lies in /home/ana/.ssh, which no run may read.",
    ]);
  });

  it("may be a folder that leads beside what is closed, or whose place could not be told", () => {
    for (const path of ["/links/circle", "/real/homes/ana/.cache", "/caches/store", "links", "~/.cache"])
      expect(saidWhereLinksLead(path), path).toBeUndefined();
  });
});
