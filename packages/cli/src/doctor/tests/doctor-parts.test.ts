import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Examinable } from "@boros/application";
import { credentialProgram, FakeGitHub, reachOnly } from "@boros/issues-github/testing";
import { createRemote, createRepository } from "@boros/workspace-git/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { compose, withPartsOfServing } from "../../commands/compose.ts";
import { doctor } from "../../commands/doctor.ts";
import { acquireInstanceLock } from "../../installation/instance-lock.ts";
import { GITHUB_API_VARIABLE } from "../../installation/issues.ts";
import { DEFAULT_LISTEN } from "../../service/serve.ts";
import { scenarioSettings, TEST_POLICY_FILE } from "../../testing/installation.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { partsOf } from "../doctor-parts.ts";

const bench = serviceBench();
/** Runs the command in this process with the parts that a test gives, and answers what it said and how it ended. */
async function run(
  parts: Parameters<typeof doctor>[2],
  more: { json?: boolean; projectFiles?: string[] } = {},
) {
  const said: string[] = [];
  const asked = {
    dataDir: join(bench.folder, "data"),
    projectFiles: [join(bench.folder, "shop.json")],
    policyFile: join(bench.folder, "policy.yaml"),
    json: false,
    listen: DEFAULT_LISTEN,
    ...more,
  };
  const code = await doctor(asked, (line) => said.push(line), parts);
  return { code, said };
}

/** Writes the file of a shop whose repository is there, and the policy of the tests. Answers the repository. */
async function shop(more: object = {}): Promise<string> {
  const repository = await createRepository(bench.folder, { "README.md": "A shop.\n" });
  const project = { id: "shop", organization: "acme", repository, ...more };
  writeFileSync(join(bench.folder, "shop.json"), JSON.stringify(project));
  writeFileSync(join(bench.folder, "policy.yaml"), TEST_POLICY_FILE);
  return repository;
}

describe("the parts of an installation", () => {
  const ABOUTS = [
    "node",
    "installation",
    "git",
    "settings",
    "data folder",
    "disk",
    "database",
    "backups",
    "lock",
    "runtime",
    "sandbox",
    "folders opened to write",
    "container",
    "GitHub",
    "notices",
    "service",
    "service log",
    "listen address",
    "local ports",
  ];
  let github: FakeGitHub | undefined;
  afterEach(() => github?.close());

  it("are told in one order, and making them looks at nothing and makes nothing", () => {
    const dataDir = join(bench.folder, "data");
    expect(partsOf(dataDir, DEFAULT_LISTEN).map((part) => part.about)).toEqual(ABOUTS);
    expect(existsSync(dataDir)).toBe(false);
    expect(bench.calls()).toEqual([]);
  });

  it("are the ones that the application of a boros that works is given", async () => {
    const repository = await shop();
    const app = compose({
      dataDir: join(bench.folder, "data"),
      project: z.any().parse({ id: "shop", organization: "acme", repository, trunk: "main" }),
    });
    try {
      expect(app.parts.map((part) => part.about)).toEqual(ABOUTS);
      const database = app.parts.find((part) => part.about === "database");
      expect(await database?.examine({ projects: [] })).toMatchObject([
        { status: "ok", where: join(bench.folder, "data", "boros.db") },
      ]);
    } finally {
      await app.store.close();
    }
  });

  it("say where a boros that works was told to listen, or the default when it was told nothing", async () => {
    const repository = await shop();
    const project = z.any().parse({ id: "shop", organization: "acme", repository, trunk: "main" });
    vi.stubEnv("HOME", bench.home);
    const seenBy = async (told: { listen?: string }) => {
      const app = compose({ dataDir: join(bench.folder, "data"), project, ...told });
      try {
        return await app.parts.find((part) => part.about === "listen address")?.examine({ projects: [] });
      } finally {
        await app.store.close();
      }
    };
    try {
      expect(await seenBy({ listen: "localhost:9000" })).toMatchObject([
        { status: "ok", seen: expect.stringContaining("boros listens on localhost:9000,") },
      ]);
      expect(await seenBy({})).toMatchObject([
        { status: "ok", seen: expect.stringContaining(`boros listens on ${DEFAULT_LISTEN},`) },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("warn of the local ports that the policy opens in a boros whose parts were made for serving, and in no other", async () => {
    const repository = await shop();
    const project = z.any().parse({ id: "shop", organization: "acme", repository, trunk: "main" });
    vi.stubEnv("HOME", bench.home);
    const settings = scenarioSettings({ isolation: { gates: "open", localPorts: true } });
    const dataDir = join(bench.folder, "data");
    const app = compose({ dataDir, project, settings });
    const seenBy = async (parts: readonly Examinable[], about: string) => {
      expect(parts.map((part) => part.about)).toEqual(ABOUTS);
      return await parts
        .find((part) => part.about === about)
        ?.examine({ projects: [], isolation: app.isolation });
    };
    try {
      const serving = withPartsOfServing(app, dataDir, "localhost:9000");
      expect(await seenBy(serving.parts, "local ports")).toMatchObject([
        { name: "local ports", status: "warn", advice: expect.stringContaining("isolation.localPorts") },
      ]);
      expect(await seenBy(serving.parts, "listen address")).toMatchObject([
        { status: "ok", seen: expect.stringContaining("boros listens on localhost:9000,") },
      ]);
      expect(serving.store).toBe(app.store);
      expect(serving.isolation).toBe(app.isolation);
      expect(await seenBy(app.parts, "local ports")).toMatchObject([{ status: "absent" }]);
    } finally {
      await app.store.close();
      vi.unstubAllEnvs();
    }
  });

  it("read the GitHub that the environment names, the data folder they were given, and this machine's service", async () => {
    github = await FakeGitHub.start();
    const helper = credentialProgram(join(bench.folder, "helper"), github.token);
    const repository = await shop();
    const remote = { url: await createRemote(bench.folder, repository), credentials: helper.program };
    const issues = { repository: "acme/shop", label: "boros", authors: ["ana"] };
    const asking = { id: "shop", organization: "acme", repository, remote, issues };
    writeFileSync(join(bench.folder, "shop.json"), JSON.stringify(asking));
    mkdirSync(join(bench.folder, "data"), { mode: 0o700 });
    writeFileSync(
      join(bench.folder, "data", "boros.db"),
      "This is no database, whatever its name says of it.\n",
    );
    const home = join(bench.folder, "a-home-of-its-own");
    const environment = { ...process.env, HOME: home, [GITHUB_API_VARIABLE]: github.url };

    // Wiring that is wrong fails here, and never asks the real GitHub.
    const undo = reachOnly(github.url);
    const { said } = await run(
      partsOf(join(bench.folder, "data"), "localhost:9000", bench.machine({}, "linux"), environment),
    ).finally(undo);

    const marked = said.map((line) => line.slice(0, 35).trimEnd());
    expect(marked).toContain("ok     GitHub (shop)");
    expect(marked).toContain("ok     remote (shop)");
    expect(marked).toContain("WRONG  database");
    expect(marked).toContain("--     service");
    expect(marked).toContain("ok     data folder");
    expect(said).toContain(
      "ok     listen address               boros listens on localhost:9000, which is this machine only: the address that the command line gives with `--listen`.",
    );
    expect(github.calls.length).toBeGreaterThan(0);
    expect(github.calls.every((call) => call.method === "GET")).toBe(true);
    expect(said.join("\n")).not.toContain(github.token);
    expect(helper.seen().home).toBe(home);
  });

  it("read the environment they were given for what signs the notices, and the lock of their data folder", async () => {
    const repository = await shop();
    const notices = { url: "https://example.test/hook", secretVariable: "SHOP_NOTICE_SECRET" };
    writeFileSync(
      join(bench.folder, "shop.json"),
      JSON.stringify({ id: "shop", organization: "acme", repository, notices }),
    );
    const dataDir = join(bench.folder, "data");
    mkdirSync(dataDir, { mode: 0o700 });
    const lock = await acquireInstanceLock(dataDir);
    try {
      const signed = await run(
        partsOf(dataDir, DEFAULT_LISTEN, bench.machine(), { SHOP_NOTICE_SECRET: "set" }),
      );
      expect(signed.said).toContain(
        "ok     notices (shop)               The variable SHOP_NOTICE_SECRET, which signs the notices, is set.",
      );
      expect(signed.said).toContain(
        `ok     lock                         A boros is working in the data folder now: process ${process.pid}.`,
      );
      const unsigned = await run(partsOf(dataDir, DEFAULT_LISTEN, bench.machine(), {}));
      expect(unsigned.said.some((line) => line.startsWith("WRONG  notices (shop)"))).toBe(true);
    } finally {
      lock.release();
    }
  });

  it("send the secret of a project to this machine or to GitHub, and nowhere else", () => {
    const elsewhere = { [GITHUB_API_VARIABLE]: "https://example.test" };
    expect(() => partsOf(join(bench.folder, "data"), DEFAULT_LISTEN, bench.machine(), elsewhere)).toThrow(
      GITHUB_API_VARIABLE,
    );
  });
});
