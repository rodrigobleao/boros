import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { durationShown, ProjectConfigSchema } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { compose } from "../../commands/compose.ts";
import { costShown, tokensShown, usageShown } from "../../shared/format.ts";
import {
  deniedOnThisMachine,
  foldersRelativePathsStartIn,
  isolationOn,
  loadSettings,
  readableOnThisMachine,
  settingsFrom,
} from "../settings.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-settings-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the settings", () => {
  it("have a default for everything, and send the work to a real agent", () => {
    const { policy, isolation } = settingsFrom({});
    expect(policy.routes.implement).toEqual({
      runtime: "claude",
      model: "claude-sonnet-5-5",
      effort: "medium",
    });
    expect(policy.maxAttemptsPerStep).toBe(2);
    expect(isolation).toEqual({
      writablePaths: [],
      readablePaths: [],
      deniedReadPaths: [],
      protectedPaths: [],
      allowedDomains: [],
      localPorts: false,
      gates: "sandboxed",
    });
  });

  it("are read from the policy file of the data folder when it has one", () => {
    const dataDir = join(folder, "with-policy");
    const file = join(folder, "policy.yaml");
    const content = [
      "maxConcurrentStreams: 3",
      "routes:",
      "  implement: { runtime: scripted }",
      "budget: { streamUsd: 10 }",
      "isolation:",
      "  allowedDomains: [registry.npmjs.org]",
    ].join("\n");
    writeFileSync(file, content);

    const named = loadSettings(dataDir, file);
    expect(named.policy).toMatchObject({
      maxConcurrentStreams: 3,
      routes: { implement: { runtime: "scripted" } },
      budget: { runUsd: 10, streamUsd: 10 },
    });
    expect(named.isolation.allowedDomains).toEqual(["registry.npmjs.org"]);
    expect(loadSettings(dataDir).policy.routes.implement.runtime).toBe("claude");
  });

  it.each([
    ["a key that boros does not know", "maxConcurentStreams: 3"],
    ["a key it does not know inside a section", "budget: { streamDollars: 10 }"],
    ["a value outside its range", "maxAttemptsPerStep: 9"],
    ["an isolation setting it does not know", "isolation: { allowDomains: [example.com] }"],
  ])("refuse %s, instead of ignoring it", (_what, content) => {
    const file = join(folder, "bad.yaml");
    writeFileSync(file, content);
    expect(() => loadSettings(folder, file)).toThrow();
  });

  it("fail when the policy file that was named does not exist", () => {
    expect(() => loadSettings(folder, join(folder, "missing.yaml"))).toThrow();
  });
});

describe("what a run may touch", () => {
  const denied = deniedOnThisMachine("/home/ana", "/data/boros");
  const machine = {
    home: "/home/ana",
    foldersRelativePathsStartIn: foldersRelativePathsStartIn("/data/boros"),
    repositories: ["/repositories/shop.git"],
    denied,
    readable: [],
  };

  it("never includes the keys of the person, their private folders, the database of boros or its backups", () => {
    expect(denied).toEqual(
      expect.arrayContaining([
        "/home/ana/.ssh",
        "/home/ana/.aws",
        "/home/ana/.config/gh",
        "/home/ana/Library/Keychains",
        "/home/ana/.okta",
        "/home/ana/.vault-token",
        "/home/ana/.terraform.d/credentials.tfrc.json",
        "/home/ana/.claude/.credentials.json",
        "/home/ana/.codex/auth.json",
        "/home/ana/Documents",
        "/data/boros/boros.db",
        "/data/boros/boros.db-wal",
        "/data/boros/backups",
      ]),
    );
  });

  it("is what the policy says, with what the machine denies always added", () => {
    const policy = settingsFrom({
      isolation: {
        deniedReadPaths: ["/srv/secrets", "/home/ana/.ssh"],
        allowedDomains: ["pypi.org"],
        writablePaths: ["/cache"],
        gates: "open",
      },
    }).isolation;
    const combined = isolationOn(policy, machine);

    expect(combined.deniedReadPaths).toEqual([...denied, "/srv/secrets"]);
    expect(combined).toMatchObject({
      allowedDomains: ["pypi.org"],
      writablePaths: ["/cache"],
      gates: "open",
    });
  });

  it("may read the installation of the Node that runs boros, when it lies under the home", () => {
    const home = "/home/ana";
    expect(readableOnThisMachine("/home/ana/.nvm/versions/node/v24.5.0/bin/node", home)).toEqual([
      "/home/ana/.nvm/versions/node/v24.5.0",
    ]);
    // A program that is not in a folder of programs is an installation of one folder.
    expect(readableOnThisMachine("/home/ana/tools/node-24/node", home)).toEqual(["/home/ana/tools/node-24"]);
    // Outside the home nothing is closed to begin with.
    expect(readableOnThisMachine("/opt/homebrew/Cellar/node/26.14.0/bin/node", home)).toEqual([]);
    expect(readableOnThisMachine("/usr/bin/node", home)).toEqual([]);
  });

  it("is not offered the home itself to read, wherever the Node that runs boros is", () => {
    expect(readableOnThisMachine("/home/ana/bin/node", "/home/ana")).toEqual([]);
    expect(readableOnThisMachine("/home/ana/node", "/home/ana")).toEqual([]);
    expect(readableOnThisMachine("/home/bin/node", "/home/ana")).toEqual([]);
    expect(readableOnThisMachine("/home/anabel/.nvm/bin/node", "/home/ana")).toEqual([]);
  });

  it("reads what the machine offers and what the policy opens, the offer first and each path once", () => {
    const policy = settingsFrom({ isolation: { readablePaths: ["/home/ana/.pyenv", "/home/ana/.nvm"] } });
    const combined = isolationOn(policy.isolation, {
      ...machine,
      readable: ["/home/ana/.nvm", "/home/ana/.volta"],
    });
    expect(combined.readablePaths).toEqual(["/home/ana/.nvm", "/home/ana/.volta", "/home/ana/.pyenv"]);
  });

  it("is not offered a path that would open one that is denied: the offer gives way", () => {
    const strict = settingsFrom({
      isolation: { deniedReadPaths: ["/home/ana/.nvm/versions/node/v24.5.0/lib"] },
    });
    const offered = [
      "/home/ana/.nvm/versions/node/v24.5.0",
      "/home/ana/.ssh/tools",
      "/home/ana",
      "/home/ana/.volta",
    ];
    const combined = isolationOn(strict.isolation, { ...machine, readable: offered });
    expect(combined.readablePaths).toEqual(["/home/ana/.volta"]);
  });

  it("refuses a policy that opens a path against a denial, of the machine or of its own", () => {
    const opening =
      (readablePaths: string[], deniedReadPaths: string[] = []) =>
      () =>
        isolationOn(settingsFrom({ isolation: { readablePaths, deniedReadPaths } }).isolation, machine);
    const refusal = /may read holds, or lies in, one that no run may read/;
    expect(opening(["/home/ana"])).toThrow(refusal);
    expect(opening(["/home/ana/.ssh/known"])).toThrow(refusal);
    expect(opening(["/home/ana/.config"])).toThrow(refusal);
    expect(opening(["/data/boros/backups/2026-12-23T000000.000Z"])).toThrow(refusal);
    expect(() =>
      settingsFrom({ isolation: { readablePaths: ["/srv"], deniedReadPaths: ["/srv/keys"] } }),
    ).toThrow(refusal);
    expect(opening(["/home/ana/.pyenv"], ["/srv/keys"])).not.toThrow();
  });

  describe("to write", () => {
    const openedToWrite = (path: string) =>
      isolationOn(settingsFrom({ isolation: { writablePaths: ["/cache", path] } }).isolation, machine)
        .writablePaths;
    const refusal = (path: string, why: string) => `${path} cannot be opened to write: it is, ${why}.`;

    it.each([
      ["/home/ana/.ssh", "/home/ana/.ssh"],
      ["/home/ana/.ssh/agent", "/home/ana/.ssh"],
      ["/home/ana/.config", "/home/ana/.config/gh"],
      ["~/.config", "/home/ana/.config/gh"],
      ["/home/ana/Documents/notes", "/home/ana/Documents"],
      ["/data/boros", "/data/boros/boros.db"],
      ["/data", "/data/boros/boros.db"],
      ["/data/boros/backups/old", "/data/boros/backups"],
    ])("is never %s, which would open %s, denied by the machine", (path, closed) => {
      expect(() => openedToWrite(path)).toThrow(
        refusal(path, `holds or lies in ${closed}, which no run may read`),
      );
    });

    it.each(["/srv/kept/shop", "/srv/kept/shop/old", "/srv/kept"])(
      "is never %s when the policy itself denies or protects /srv/kept/shop",
      (path) => {
        for (const [key, verb] of [
          ["deniedReadPaths", "read"],
          ["protectedPaths", "write"],
        ] as const)
          expect(() =>
            settingsFrom({ isolation: { writablePaths: [path], [key]: ["/srv/kept/shop"] } }),
          ).toThrow(refusal(path, `holds or lies in /srv/kept/shop, which no run may ${verb}`));
      },
    );

    it.each(["/repositories/shop.git", "/repositories/shop.git/hooks", "/repositories"])(
      "is never %s, which would open the repository of a project",
      (path) => {
        expect(() => openedToWrite(path)).toThrow(
          refusal(path, "holds or lies in /repositories/shop.git, which no run may write"),
        );
      },
    );

    it.each(["/home/ana", "/home/ana/", "/home", "/"])("is never %s, which would open the home", (path) => {
      expect(() => openedToWrite(path)).toThrow(refusal(path, "or holds, the home of the user, /home/ana"));
    });

    it.each([
      "/home/ana/.cache/pnpm",
      "~/.cache/pnpm",
      "/home/ana/.ssh-2",
      "/home/ana-2",
      "/data/boros-2",
      "/repositories/shop.git-2",
      "/not/there/yet",
    ])("may be %s, which opens nothing that is closed", (path) => {
      expect(openedToWrite(path)).toEqual(["/cache", path]);
    });
  });

  it("is given to every run with what this machine denies and offers", async () => {
    const dataDir = join(folder, "composed");
    const project = ProjectConfigSchema.parse({
      id: "shop",
      organization: "acme",
      repository: "/nowhere.git",
    });
    const app = compose({ dataDir, project, settings: settingsFrom({}) });
    try {
      expect(app.isolation.readablePaths).toEqual(readableOnThisMachine(process.execPath, homedir()));
      expect(app.isolation.deniedReadPaths).toEqual(deniedOnThisMachine(homedir(), dataDir));
      expect(app.isolation.protectedPaths).toEqual([join(dataDir, "known-places"), "/nowhere.git"]);
    } finally {
      await app.store.close();
    }
  });

  it("holds the gates in a sandbox unless the policy says they run open", () => {
    expect(settingsFrom({}).isolation.gates).toBe("sandboxed");
  });
});

describe("what a stream consumed, as shown to a person", () => {
  it("is short and rounded", () => {
    expect([tokensShown(950), tokensShown(14_230), tokensShown(2_800_000)]).toEqual(["950", "14.2k", "2.8M"]);
    expect([durationShown(400), durationShown(59_600), durationShown(200_000)]).toEqual([
      "0s",
      "1m 0s",
      "3m 20s",
    ]);
    expect(costShown(123_456)).toBe("$0.12");
  });

  it("says the sessions, the tokens of every kind together, the cost and the time", () => {
    const usage = {
      ...NO_USAGE,
      inputTokens: 1_000,
      cacheWriteTokens: 2_000,
      cacheReadTokens: 30_000,
      outputTokens: 500,
      costMicroUsd: 81_000,
      durationMs: 65_000,
    };
    expect(usageShown(1, usage)).toBe("1 session, 33.5k tokens, $0.08, 1m 5s");
    expect(usageShown(3, NO_USAGE)).toBe("3 sessions, 0 tokens, $0.00, 0s");
  });
});
