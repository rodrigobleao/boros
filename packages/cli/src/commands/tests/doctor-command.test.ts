import { existsSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FindingSchema } from "@boros/application";
import { MAX_DISK_FLOOR_GIGABYTES } from "@boros/kernel";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { USAGE } from "../../constants.ts";
import { ALL_OK, doctorBench, marked, USUAL } from "../../testing/doctor-command.ts";
import { TEST_POLICY_FILE, type TestInstallation } from "../../testing/installation.ts";

const TIMEOUT_MS = 60_000;

const bench = doctorBench();
const boros = bench.boros;
let installed: TestInstallation;
// The bench makes the installation first: its hook was the first one set.
beforeEach(() => {
  installed = bench.installed();
});

describe("boros doctor, from the command line", () => {
  it(
    "finds everything that an installation with the scripted runtime needs, ends with 0, and changes nothing",
    () => {
      const before = readdirSync(installed.folder, { recursive: true }).sort();
      const result = boros("doctor", ...USUAL);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(marked(result.stdout)).toEqual(ALL_OK);
      expect(result.stdout).toMatch(
        /\n\n23 looked at: 9 ok, 0 warn, 0 wrong, 14 absent\. boros has what it needs here\.\n$/,
      );
      expect(result.stdout).toContain(
        "ok     repository (shop)            The repository is there and holds the trunk main.\n",
      );
      expect(readdirSync(installed.folder, { recursive: true }).sort()).toEqual(before);
      expect(existsSync(installed.dataDir)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "says that a project file is broken, still looks at what needs no project, and fails",
    () => {
      writeFileSync(join(installed.folder, "project.json"), '{ "id": "shop", ');
      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(marked(result.stdout)).toEqual([
        "WRONG  project file",
        "ok     policy file",
        "ok     node",
        "ok     installation",
        "ok     git",
        "--     data folder",
        "--     disk",
        "--     database",
        "--     backups",
        "ok     lock",
        "ok     runtime scripted",
        "--     sandbox",
        "--     folders opened to write",
        "--     service",
        "--     service log",
        "ok     listen address",
        "--     local ports",
      ]);
      expect(result.stdout).toContain("The project file is not a JSON document.");
      expect(result.stdout).toContain(`       at: ${join(realpathSync(installed.folder), "project.json")}\n`);
      expect(result.stdout).toMatch(
        /1 wrong, 9 absent\. boros cannot work here until what is WRONG is put right\.\n$/,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "says that a project file is missing, and that one is needed when none is named",
    () => {
      const missing = boros(
        "doctor",
        "--project",
        "nowhere.json",
        "--data",
        "data",
        "--policy",
        "policy.yaml",
      );
      expect(missing.status).toBe(1);
      expect(missing.stdout).toContain(
        "WRONG  project file                 The project file cannot be read.",
      );

      const none = boros("doctor", "--data", "data", "--policy", "policy.yaml");
      expect(none.status).toBe(1);
      expect(none.stderr).toBe("");
      expect(none.stdout).toContain("No project file was named, and boros works on a project.");
      expect(none.stdout).toContain("       do: Name one with --project <project.json>.");
    },
    TIMEOUT_MS,
  );

  it(
    "says how to make a repository that is missing",
    () => {
      rmSync(installed.project.repository, { recursive: true });
      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) => line.replace("ok     repository", "WRONG  repository")),
      );
      expect(result.stdout).toContain("The repository of the project is not there.");
      expect(result.stdout).toContain("       do: A project that names no remote needs a bare repository");
    },
    TIMEOUT_MS,
  );

  it(
    "says that the disk is under the floor of the policy, that no new work starts, and fails",
    () => {
      const floor = `disk:\n  floorGigabytes: ${MAX_DISK_FLOOR_GIGABYTES}\n`;
      writeFileSync(
        join(installed.folder, "policy.yaml"),
        TEST_POLICY_FILE.replace("disk:\n  floorGigabytes: 0\n", floor),
      );
      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(marked(result.stdout)).toEqual(ALL_OK.map((line) => line.replace("--     disk", "WRONG  disk")));
      expect(result.stdout).toMatch(
        new RegExp(
          `WRONG  disk {25}The disk of the data folder has \\d+ GB free, under the floor of ${MAX_DISK_FLOOR_GIGABYTES} GB of the policy: boros starts no run, gate or review until there is room\\.\n`,
        ),
      );
      // The data folder is not there: the disk is read where it would be made, and nothing is made.
      expect(result.stdout).toContain(`       at: ${realpathSync(installed.folder)}\n`);
      expect(result.stdout).toContain(
        "lower `disk.floorGigabytes` in the policy file, where 0 turns the floor off.",
      );
      expect(existsSync(installed.dataDir)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "gives the list as data with --json, in the same order, with the paths that only the command line shows",
    () => {
      const result = boros("doctor", ...USUAL, "--json");
      const output = z
        .strictObject({ canWork: z.boolean(), findings: z.array(FindingSchema) })
        .parse(JSON.parse(result.stdout));

      expect(result.status).toBe(0);
      expect(output.canWork).toBe(true);
      const shown = output.findings.map((finding) => {
        const mark = { ok: "ok", warn: "WARN", wrong: "WRONG", absent: "--" }[finding.status];
        return `${mark.padEnd(7)}${finding.name}${finding.project ? ` (${finding.project})` : ""}`;
      });
      expect(shown).toEqual(ALL_OK);
      expect(output.findings.find((finding) => finding.name === "repository")?.where).toBe(
        installed.project.repository,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "says where boros listens: the address that --listen gives, which is wrong when it is not this machine",
    () => {
      const here = boros("doctor", ...USUAL, "--listen", "localhost:9000");
      expect(here.status).toBe(0);
      expect(here.stdout).toContain(
        "ok     listen address               boros listens on localhost:9000, which is this machine only: the address that the command line gives with `--listen`.\n",
      );

      const elsewhere = boros("doctor", ...USUAL, "--listen", "0.0.0.0:9000");
      expect(elsewhere.status).toBe(1);
      expect(elsewhere.stderr).toBe("");
      expect(marked(elsewhere.stdout)).toEqual(
        ALL_OK.map((line) => line.replace("ok     listen address", "WRONG  listen address")),
      );
      expect(elsewhere.stdout).toContain("and 0.0.0.0 is not it");
      expect(elsewhere.stdout).toContain("       said: 0.0.0.0:9000\n");
    },
    TIMEOUT_MS,
  );

  it(
    "looks at several projects at once, each under its own name",
    () => {
      const blog = { ...installed.project, id: "blog", repository: join(installed.folder, "blog.git") };
      writeFileSync(join(installed.folder, "blog.json"), JSON.stringify(blog));
      const result = boros("doctor", ...USUAL, "--project", "blog.json");

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        expect.arrayContaining(["ok     repository (shop)", "WRONG  repository (blog)"]),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "says last, with --rehearse, that nothing was rehearsed when the policy file does not read",
    () => {
      writeFileSync(join(installed.folder, "policy.yaml"), "isolation: { gates: ajar }");
      const result = boros("doctor", "--rehearse", ...USUAL);

      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(marked(result.stdout).at(-1)).toBe("WRONG  rehearsal of the gates");
      expect(result.stdout).toContain("is not known and nothing was rehearsed.\n");
      expect(existsSync(installed.dataDir)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it("is in the usage text, which says that it changes nothing and what the flag of the rehearsal does", () => {
    const told = USAGE.replace(/\s+/g, " ");
    expect(USAGE).toMatch(/^ {2}doctor \[--json\] \[--rehearse\]\n {26}look at this machine/m);
    expect(told).toContain(
      "doctor [--json] [--rehearse] look at this machine and this installation, and say of each part whether boros has what it needs there and what to do about what is wrong; it changes nothing, spends nothing, and ends with 0 when nothing is wrong; --project may be given several times, or not at all; --listen is the address that serve is given, when it is not the default; with --rehearse, the one exception to a look that changes nothing, it then runs the setup and the gates of each project on its trunk, held as those of a stream are: it reads the remote, as the start of a stream does, and makes a workspace of the trunk; it takes minutes, spends no model, stops at the first command of a project that does not pass, works beside a boros serve, and leaves nothing behind",
    );
  });
});
