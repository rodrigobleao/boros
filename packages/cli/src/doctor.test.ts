import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Finding, FindingSchema } from "@boros/application";
import { partThatFails, partThatFinds } from "@boros/application/testing";
import { credentialProgram, FakeGitHub } from "@boros/issues-github/testing";
import { ProjectIdSchema } from "@boros/kernel";
import { createRemote, createRepository } from "@boros/workspace-git/testing";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { compose } from "./compose.ts";
import { EXIT_FAILED, EXIT_OK } from "./constants.ts";
import { doctor, doctorLines } from "./doctor.ts";
import { partsOf } from "./doctor-parts.ts";
import { acquireInstanceLock } from "./instance-lock.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import { TEST_POLICY_FILE } from "./testing/installation.ts";
import { serviceBench } from "./testing/service-bench.ts";

const bench = serviceBench();
const SHOP = ProjectIdSchema.parse("shop");

const GIT: Finding = { name: "git", status: "ok", seen: "git 2.50.0 is here." };
const REMOTE: Finding = {
  name: "remote",
  project: SHOP,
  status: "absent",
  seen: "The project names no remote.",
};
const DATABASE: Finding = {
  name: "database",
  status: "wrong",
  seen: "The database is at version 9.",
  where: "/data/boros.db",
  said: "first line\nsecond line",
  advice: "Use the boros that made it.",
};

describe("what a look found, as the command line shows it", () => {
  it("gives each finding one line, with a mark that reads without colour, and its project beside its name", () => {
    expect(doctorLines([GIT, REMOTE])).toEqual([
      "ok     git                          git 2.50.0 is here.",
      "--     remote (shop)                The project names no remote.",
      "",
      "2 looked at: 1 ok, 0 wrong, 1 absent. boros has what it needs here.",
    ]);
  });

  it("puts under a wrong one where it is, what was said of it line by line, and what to do", () => {
    expect(doctorLines([DATABASE, GIT])).toEqual([
      "WRONG  database                     The database is at version 9.",
      "       at: /data/boros.db",
      "       said: first line",
      "       said: second line",
      "       do: Use the boros that made it.",
      "ok     git                          git 2.50.0 is here.",
      "",
      "2 looked at: 1 ok, 1 wrong, 0 absent. boros cannot work here until what is WRONG is put right.",
    ]);
  });

  it("leaves out what a wrong finding does not have, and what one that is not wrong has", () => {
    const bare: Finding = {
      name: "service",
      status: "wrong",
      seen: "It is not running.",
      said: "",
      advice: "Start it.",
    };
    const chatty: Finding = { ...GIT, where: "/usr/bin/git", said: "git version 2.50.0" };
    expect(doctorLines([bare, chatty]).slice(0, 3)).toEqual([
      "WRONG  service                      It is not running.",
      "       do: Start it.",
      "ok     git                          git 2.50.0 is here.",
    ]);
  });

  it("says that boros has what it needs when nothing was looked at", () => {
    expect(doctorLines([])).toEqual([
      "",
      "0 looked at: 0 ok, 0 wrong, 0 absent. boros has what it needs here.",
    ]);
  });
});

const OutputSchema = z.strictObject({ canWork: z.boolean(), findings: z.array(FindingSchema) });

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

describe("the doctor command", () => {
  it("says the files first and then every part, and ends well when nothing is wrong", async () => {
    await shop();
    const { code, said } = await run([partThatFinds("git", [GIT]), partThatFinds("remote", [REMOTE])]);
    expect(code).toBe(EXIT_OK);
    expect(said).toEqual([
      "ok     project file (shop)          The project file reads as the project shop.",
      "ok     policy file                  The policy file reads as a policy.",
      "ok     git                          git 2.50.0 is here.",
      "--     remote (shop)                The project names no remote.",
      "",
      "4 looked at: 3 ok, 0 wrong, 1 absent. boros has what it needs here.",
    ]);
  });

  it("tells the parts the projects and the policy that it could read", async () => {
    await shop();
    const part = partThatFinds("git", [GIT]);
    await run([part]);
    expect(part.asked).toHaveLength(1);
    expect(part.asked[0]?.projects.map((project) => project.id)).toEqual(["shop"]);
    expect(part.asked[0]?.policy?.routes.implement.runtime).toBe("scripted");
    expect(part.asked[0]?.isolation?.gates).toBe("open");
  });

  it("fails when something is wrong, also when it is a part that could not look", async () => {
    await shop();
    expect((await run([partThatFinds("database", [DATABASE])])).code).toBe(EXIT_FAILED);
    const failed = await run([partThatFails("sandbox", new Error("no sandbox"))]);
    expect(failed.code).toBe(EXIT_FAILED);
    expect(failed.said).toContain("       said: no sandbox");
  });

  it("gives everything as data with --json: one line, with what only the command line may see", async () => {
    await shop();
    const { code, said } = await run([partThatFinds("database", [DATABASE])], { json: true });
    expect(code).toBe(EXIT_FAILED);
    expect(said).toHaveLength(1);
    const output = OutputSchema.parse(JSON.parse(said[0] ?? ""));
    expect(output.canWork).toBe(false);
    expect(output.findings.map((finding) => finding.name)).toEqual([
      "project file",
      "policy file",
      "database",
    ]);
    expect(output.findings[2]).toEqual(DATABASE);
  });

  it("looks with the parts of the installation when it is given no other, and makes no data folder", async () => {
    await shop();
    writeFileSync(join(bench.folder, "broken.json"), "{");
    const { code, said } = await run(undefined, {
      json: true,
      projectFiles: [join(bench.folder, "broken.json")],
    });
    const output = OutputSchema.parse(JSON.parse(said[0] ?? ""));
    expect(code).toBe(EXIT_FAILED);
    expect(output.findings.map((finding) => finding.name)).toEqual(
      expect.arrayContaining(["node", "git", "lock"]),
    );
    expect(existsSync(join(bench.folder, "data"))).toBe(false);
  });

  it("is wrong when the service is installed and not running, as launchd says it", async () => {
    await shop();
    mkdirSync(dirname(bench.agent()), { recursive: true });
    writeFileSync(bench.agent(), "<plist/>");
    const machine = bench.machine({ print: { code: 0, out: "state = waiting" } });

    const { code, said } = await run(partsOf(join(bench.folder, "data"), machine));

    expect(code).toBe(EXIT_FAILED);
    const at = said.indexOf(
      "WRONG  service                      The service is installed and is not running.",
    );
    expect(at).toBeGreaterThan(0);
    expect(said[at + 1]).toMatch(/^ {7}do: Read service\.log in the data folder/);
    expect(said.at(-1)).toMatch(/ 1 wrong, .*boros cannot work here until what is WRONG is put right\.$/);
    expect(existsSync(join(bench.folder, "data"))).toBe(false);
  });
});

describe("the parts of an installation", () => {
  const ABOUTS = [
    "node",
    "installation",
    "git",
    "data folder",
    "database",
    "lock",
    "runtime",
    "sandbox",
    "container",
    "GitHub",
    "notices",
    "service",
  ];
  let github: FakeGitHub | undefined;
  afterEach(() => github?.close());

  it("are told in one order, and making them looks at nothing and makes nothing", () => {
    const dataDir = join(bench.folder, "data");
    expect(partsOf(dataDir).map((part) => part.about)).toEqual(ABOUTS);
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

  it("read the GitHub that the environment names, the data folder they were given, and this machine's service", async () => {
    github = await FakeGitHub.start();
    const helper = credentialProgram(join(bench.folder, "helper"), github.token);
    const repository = await shop();
    const remote = { url: await createRemote(bench.folder, repository), credentials: helper.program };
    const issues = { repository: "acme/shop", label: "boros", authors: ["ana"] };
    const asking = { id: "shop", organization: "acme", repository, remote, issues };
    writeFileSync(join(bench.folder, "shop.json"), JSON.stringify(asking));
    mkdirSync(join(bench.folder, "data"));
    writeFileSync(
      join(bench.folder, "data", "boros.db"),
      "This is no database, whatever its name says of it.\n",
    );
    const home = join(bench.folder, "a-home-of-its-own");
    const environment = { ...process.env, HOME: home, [GITHUB_API_VARIABLE]: github.url };

    const { said } = await run(partsOf(join(bench.folder, "data"), bench.machine({}, "linux"), environment));

    const marked = said.map((line) => line.slice(0, 35).trimEnd());
    expect(marked).toContain("ok     GitHub (shop)");
    expect(marked).toContain("ok     remote (shop)");
    expect(marked).toContain("WRONG  database");
    expect(marked).toContain("--     service");
    expect(marked).toContain("ok     data folder");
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
    mkdirSync(dataDir);
    const lock = await acquireInstanceLock(dataDir);
    try {
      const signed = await run(partsOf(dataDir, bench.machine(), { SHOP_NOTICE_SECRET: "set" }));
      expect(signed.said).toContain(
        "ok     notices (shop)               The variable SHOP_NOTICE_SECRET, which signs the notices, is set.",
      );
      expect(signed.said).toContain(
        `ok     lock                         A boros is working in the data folder now: process ${process.pid}.`,
      );
      const unsigned = await run(partsOf(dataDir, bench.machine(), {}));
      expect(unsigned.said.some((line) => line.startsWith("WRONG  notices (shop)"))).toBe(true);
    } finally {
      lock.release();
    }
  });

  it("send the secret of a project to this machine or to GitHub, and nowhere else", () => {
    const elsewhere = { [GITHUB_API_VARIABLE]: "https://example.test" };
    expect(() => partsOf(join(bench.folder, "data"), bench.machine(), elsewhere)).toThrow(
      GITHUB_API_VARIABLE,
    );
  });
});
