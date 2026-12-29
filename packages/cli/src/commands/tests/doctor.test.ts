import { existsSync, mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Finding, FindingSchema } from "@boros/application";
import { partThatFails, partThatFinds } from "@boros/application/testing";
import { ProjectIdSchema } from "@boros/kernel";
import { createRepository } from "@boros/workspace-git/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EXIT_FAILED, EXIT_OK } from "../../constants.ts";
import { partsOf } from "../../doctor/doctor-parts.ts";
import { DEFAULT_LISTEN } from "../../service/serve.ts";
import { SERVICE_LABEL } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { TEST_POLICY_FILE } from "../../testing/installation.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { doctor, doctorLines } from "../doctor.ts";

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
const LOG: Finding = {
  name: "service log",
  status: "warn",
  seen: "The service log has grown past its limit.",
  where: "/data/service.log",
  said: "first line\nsecond line",
  advice: "Move it aside.",
};

function installServiceIn(folder: string, served: readonly string[]): void {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  const spec = { label: SERVICE_LABEL, path: undefined, workingDirectory: folder };
  const started = ["node", join(folder, "service-launcher.mts"), "/boros", ...served];
  writeFileSync(
    bench.agent(),
    propertyList({ ...spec, logFile: join(folder, "service.log"), arguments: started }),
  );
}

describe("what a look found, as the command line shows it", () => {
  it("gives each finding one line, with a mark that reads without colour, and its project beside its name", () => {
    expect(doctorLines([GIT, REMOTE])).toEqual([
      "ok     git                          git 2.50.0 is here.",
      "--     remote (shop)                The project names no remote.",
      "",
      "2 looked at: 1 ok, 0 warn, 0 wrong, 1 absent. boros has what it needs here.",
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
      "2 looked at: 1 ok, 0 warn, 1 wrong, 0 absent. boros cannot work here until what is WRONG is put right.",
    ]);
  });

  it("marks a warning with a mark of its own, puts under it what it puts under a wrong one, and counts it", () => {
    expect(doctorLines([LOG, GIT, REMOTE])).toEqual([
      "WARN   service log                  The service log has grown past its limit.",
      "       at: /data/service.log",
      "       said: first line",
      "       said: second line",
      "       do: Move it aside.",
      "ok     git                          git 2.50.0 is here.",
      "--     remote (shop)                The project names no remote.",
      "",
      "3 looked at: 1 ok, 1 warn, 0 wrong, 1 absent. boros has what it needs here.",
    ]);
    expect(doctorLines([LOG, DATABASE, LOG]).at(-1)).toBe(
      "3 looked at: 0 ok, 2 warn, 1 wrong, 0 absent. boros cannot work here until what is WRONG is put right.",
    );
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
      "0 looked at: 0 ok, 0 warn, 0 wrong, 0 absent. boros has what it needs here.",
    ]);
  });
});

const OutputSchema = z.strictObject({ canWork: z.boolean(), findings: z.array(FindingSchema) });

/** Runs the command in this process with the parts that a test gives, and answers what it said and how it ended. */
async function run(
  parts: Parameters<typeof doctor>[2],
  more: { json?: boolean; projectFiles?: string[]; listen?: string } = {},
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
      "4 looked at: 3 ok, 0 warn, 0 wrong, 1 absent. boros has what it needs here.",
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

  it("ends well when a part warns and nothing is wrong, and gives the warning whole with --json", async () => {
    await shop();
    const told = await run([partThatFinds("service log", [LOG]), partThatFinds("git", [GIT])]);
    expect(told.code).toBe(EXIT_OK);
    expect(told.said).toContain(
      "WARN   service log                  The service log has grown past its limit.",
    );
    expect(told.said.at(-1)).toBe(
      "4 looked at: 3 ok, 1 warn, 0 wrong, 0 absent. boros has what it needs here.",
    );

    const { code, said } = await run([partThatFinds("service log", [LOG])], { json: true });
    expect(code).toBe(EXIT_OK);
    const output = OutputSchema.parse(JSON.parse(said[0] ?? ""));
    expect(output.canWork).toBe(true);
    expect(output.findings[2]).toEqual(LOG);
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

    const { code, said } = await run(partsOf(join(bench.folder, "data"), DEFAULT_LISTEN, machine));

    expect(code).toBe(EXIT_FAILED);
    const at = said.indexOf(
      "WRONG  service                      The service is installed and is not running.",
    );
    expect(at).toBeGreaterThan(0);
    expect(said).toContain(
      "ok     listen address               boros listens on 127.0.0.1:8787, which is this machine only: the address that the installed service is started with.",
    );
    expect(said[at + 1]).toMatch(/^ {7}do: Read service\.log in the data folder/);
    expect(said.at(-1)).toMatch(/ 1 wrong, .*boros cannot work here until what is WRONG is put right\.$/);
    expect(existsSync(join(bench.folder, "data"))).toBe(false);
  });

  it("warns of a service log that has grown and of local ports that the policy of the service opens, and ends well", async () => {
    await shop();
    const policy = join(bench.folder, "policy.yaml");
    writeFileSync(policy, TEST_POLICY_FILE.replace("gates: open", "gates: open\n  localPorts: true"));
    const service = join(bench.folder, "elsewhere");
    const log = join(service, "service.log");
    mkdirSync(service, { recursive: true });
    writeFileSync(log, "");
    truncateSync(log, 100_000_000);
    installServiceIn(service, ["--data", service, "--policy", policy]);
    const machine = bench.machine({ print: { code: 0, out: "state = running\n\tpid = 4711\n" } });

    const { code, said } = await run(partsOf(join(bench.folder, "data"), DEFAULT_LISTEN, machine));

    const logAt = said.indexOf(
      "WARN   service log                  The service log holds 100 MB, at or past the limit of 100 MB, and boros never cuts this file.",
    );
    expect(logAt).toBeGreaterThan(0);
    expect(said[logAt + 1]).toBe(`       at: ${log}`);
    expect(said[logAt + 2]).toMatch(
      /^ {7}do: Move the file aside or remove it, then start the service again/,
    );
    const portsAt = said.findIndex((line) => line.startsWith("WARN   local ports"));
    expect(portsAt).toBeGreaterThan(logAt);
    expect(said[portsAt]).toContain(
      "The policy that the installed service is started with opens the local ports",
    );
    expect(said[portsAt + 1]).toBe(`       at: ${policy}`);
    expect(said[portsAt + 2]).toMatch(/^ {7}do: Set `isolation\.localPorts` to false in the policy file/);
    expect(said.at(-1)).toMatch(/ 2 warn, 0 wrong, .*boros has what it needs here\.$/);
    expect(code).toBe(EXIT_OK);
  });

  it("warns that it judges nothing of the local ports of a service started with another policy, and ends well", async () => {
    await shop();
    const theirs = join(bench.folder, "elsewhere", "theirs.yaml");
    installServiceIn(dirname(theirs), ["--data", dirname(theirs), "--policy", theirs]);
    const machine = bench.machine({ print: { code: 0, out: "state = running\n" } });

    const { code, said } = await run(partsOf(join(bench.folder, "data"), DEFAULT_LISTEN, machine));

    const portsAt = said.findIndex((line) => line.startsWith("WARN   local ports"));
    expect(said[portsAt]).toContain("is started with another policy file than the one this look read");
    expect(said[portsAt + 1]).toBe(`       at: ${theirs}`);
    expect(said[portsAt + 2]).toMatch(/^ {7}do: Look again with `--policy` naming the policy file/);
    expect(said.at(-1)).toMatch(/ 1 warn, 0 wrong, .*boros has what it needs here\.$/);
    expect(code).toBe(EXIT_OK);
  });
});
