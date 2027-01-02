import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { zodSays } from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { readFiles } from "../doctor-files.ts";
import { DEFAULT_ROUTES } from "../settings.ts";

const root = mkdtempSync(join(tmpdir(), "boros-doctor-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MACHINE = { home: "/home/ana", execPath: "/home/ana/.nodes/24/bin/node" };

let cases = 0;
/** A folder of its own, with the files that a test says, and the path of each. */
function folderWith(files: Readonly<Record<string, string>>): {
  folder: string;
  at: (name: string) => string;
} {
  const folder = join(root, `case-${++cases}`);
  mkdirSync(join(folder, "data"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return { folder, at: (name) => join(folder, name) };
}

const SHOP = JSON.stringify({ id: "shop", organization: "acme", repository: "/repositories/shop.git" });
const BLOG = JSON.stringify({ id: "blog", organization: "acme", repository: "kept/blog.git" });

const LISTED = "`boros` with no argument lists what a project file may name.";

const NO_POLICY = {
  name: "policy file",
  status: "absent",
  seen: "No policy file is named and the data folder holds none: boros works under its defaults.",
};

describe("reading the project files that the command line names", () => {
  it("reads each project, in the order given, with its repository as a whole path", () => {
    const { folder, at } = folderWith({ "shop.json": SHOP, "blog.json": BLOG });
    const named = [at("shop.json"), relative(process.cwd(), at("blog.json"))];

    const read = readFiles(
      { dataDir: join(folder, "data"), projectFiles: named, policyFile: undefined },
      MACHINE,
    );

    expect(read.findings).toEqual([
      {
        name: "project file",
        project: "shop",
        where: at("shop.json"),
        status: "ok",
        seen: "The project file reads as the project shop.",
      },
      {
        name: "project file",
        project: "blog",
        where: at("blog.json"),
        status: "ok",
        seen: "The project file reads as the project blog.",
      },
      NO_POLICY,
    ]);
    expect(read.installed.projects.map((project) => `${project.id} ${project.repository}`)).toEqual([
      "shop /repositories/shop.git",
      `blog ${resolve("kept/blog.git")}`,
    ]);
    expect(read.installed.projects[0]?.trunk).toBe("main");
    expect(read.installed).not.toHaveProperty("hasProjectNotRead");
  });

  it("says that a project is needed when none is named, and still reads the policy", () => {
    const { folder } = folderWith({});
    const read = readFiles(
      { dataDir: join(folder, "data"), projectFiles: [], policyFile: undefined },
      MACHINE,
    );
    expect(read.findings).toEqual([
      {
        name: "project file",
        status: "wrong",
        seen: "No project file was named, and boros works on a project.",
        advice: `Name one with --project <project.json>. ${LISTED}`,
      },
      NO_POLICY,
    ]);
    expect(read.installed.projects).toEqual([]);
    expect(read.installed.policy?.routes).toMatchObject(DEFAULT_ROUTES);
  });

  it("makes a finding of a file that is not there, and goes on with the others", () => {
    const { folder, at } = folderWith({ "shop.json": SHOP });
    const named = [at("gone.json"), at("shop.json")];
    const read = readFiles(
      { dataDir: join(folder, "data"), projectFiles: named, policyFile: undefined },
      MACHINE,
    );

    expect(read.findings[0]).toEqual({
      name: "project file",
      where: at("gone.json"),
      status: "wrong",
      seen: "The project file cannot be read.",
      said: expect.stringContaining("ENOENT"),
      advice: `Name with --project a file that is there and can be read: a JSON document that says what the project is. ${LISTED}`,
    });
    expect(read.findings[1]).toMatchObject({ status: "ok", project: "shop" });
    expect(read.installed.projects.map((project) => project.id)).toEqual(["shop"]);
    expect(read.installed.hasProjectNotRead).toBe(true);
  });

  it("makes a finding of a file that is no JSON, with what the parser said", () => {
    const { folder, at } = folderWith({ "shop.json": '{ "id": "shop", }' });
    const read = readFiles(
      { dataDir: join(folder, "data"), projectFiles: [at("shop.json")], policyFile: undefined },
      MACHINE,
    );
    expect(read.findings[0]).toEqual({
      name: "project file",
      where: at("shop.json"),
      status: "wrong",
      seen: "The project file is not a JSON document.",
      said: expect.stringContaining("JSON"),
      advice: "Correct it where the message says: a project file is one JSON object.",
    });
    expect(read.installed.projects).toEqual([]);
  });

  it("shows what the schema says of a file that is no project, each thing with its key", () => {
    const one = { id: "shop", organization: "acme" };
    const three = { id: "shop", organisation: "acme", repository: 3, gates: [{ name: "x" }] };
    const says = (field: string) => zodSays(ProjectConfigSchema, three, field);
    const { folder, at } = folderWith({
      "one.json": JSON.stringify(one),
      "three.json": JSON.stringify(three),
    });
    const named = [at("one.json"), at("three.json")];
    const read = readFiles(
      { dataDir: join(folder, "data"), projectFiles: named, policyFile: undefined },
      MACHINE,
    );

    expect(read.findings[0]).toEqual({
      name: "project file",
      where: at("one.json"),
      status: "wrong",
      seen: "The project file does not read as a project: one thing is wrong with it.",
      said: `repository: ${zodSays(ProjectConfigSchema, one, "repository")}`,
      advice: `Correct each key that is named. ${LISTED}`,
    });
    expect(read.findings[1]).toMatchObject({
      seen: "The project file does not read as a project: 4 things are wrong with it.",
      said: [
        `organization: ${says("organization")}`,
        `repository: ${says("repository")}`,
        `gates.0.command: ${says("gates.0.command")}`,
        `the file: ${says("")}`,
      ].join("\n"),
    });
  });
});

describe("reading the policy file", () => {
  const POLICY = "routes:\n  implement:\n    runtime: scripted\nisolation:\n  gates: open\n";
  const read = (folder: string, policyFile?: string) =>
    readFiles({ dataDir: join(folder, "data"), projectFiles: [], policyFile }, MACHINE);

  it("works under the defaults when there is none, with what this machine denies and offers", () => {
    const { folder } = folderWith({});
    const { installed } = read(folder);
    expect(installed.policy?.routes.implement.runtime).toBe("claude");
    expect(installed.isolation?.gates).toBe("sandboxed");
    expect(installed.isolation?.deniedReadPaths).toContain("/home/ana/.ssh");
    expect(installed.isolation?.deniedReadPaths).toContain(join(folder, "data", "boros.db"));
    expect(installed.isolation?.readablePaths).toEqual(["/home/ana/.nodes/24"]);
    expect(installed.writtenIsolation?.isolation).toMatchObject({ deniedReadPaths: [], readablePaths: [] });
    expect(installed.policyFile).toBe(join(folder, "data", "policy.yaml"));
  });

  it("reads the one of the data folder when none is named, and says where it is", () => {
    const { folder, at } = folderWith({ "data/policy.yaml": POLICY });
    const found = read(folder);
    expect(found.findings[1]).toEqual({
      name: "policy file",
      where: at("data/policy.yaml"),
      status: "ok",
      seen: "The policy file reads as a policy.",
    });
    expect(found.installed.policy?.routes.implement.runtime).toBe("scripted");
    expect(found.installed.isolation?.gates).toBe("open");
  });

  it("reads the one that is named before the one of the data folder", () => {
    const { folder, at } = folderWith({ "data/policy.yaml": "routes: 3\n", "mine.yaml": POLICY });
    const found = read(folder, relative(process.cwd(), at("mine.yaml")));
    expect(found.findings[1]).toMatchObject({ status: "ok", where: at("mine.yaml") });
    expect(found.installed.policyFile).toBe(at("mine.yaml"));
  });

  it("makes a finding of a named file that is not there, and leaves the policy unknown", () => {
    const { folder, at } = folderWith({});
    const found = read(folder, at("gone.yaml"));
    expect(found.findings[1]).toEqual({
      name: "policy file",
      where: at("gone.yaml"),
      status: "wrong",
      seen: "The policy file does not read as a policy.",
      said: expect.stringContaining("ENOENT"),
      advice:
        "Correct what is named. A key that boros does not know is refused, so check how each one is spelled.",
    });
    expect(found.installed).toEqual({ projects: [] });
  });

  it("shows what the schema says of a policy with a key that boros does not know", () => {
    const { folder, at } = folderWith({
      "typo.yaml": "routes:\n  implement:\n    runtime: scripted\n    modle: x\nisolaton: {}\n",
    });
    // The settings read the whole file as a policy: no key of it is the isolation, and its routes
    // replace the default ones.
    const typo = { routes: { implement: { runtime: "scripted", modle: "x" } }, isolaton: {} };
    const says = (field: string) => zodSays(PolicySchema, typo, field);
    expect(read(folder, at("typo.yaml")).findings[1]).toMatchObject({
      status: "wrong",
      said: `routes.implement: ${says("routes.implement")}\nthe file: ${says("")}`,
    });
  });

  it("refuses a policy that opens to a run a path that this machine never lets one read", () => {
    const { folder, at } = folderWith({
      "open.yaml": "isolation:\n  readablePaths:\n    - /home/ana/.ssh\n",
    });
    const found = read(folder, at("open.yaml"));
    expect(found.findings[1]).toMatchObject({
      status: "wrong",
      said: "readablePaths: A path that a run may read holds, or lies in, one that no run may read.",
    });
    expect(found.installed.policy).toBeUndefined();
  });

  it.each([
    ["/home/ana", "or holds, the home of the user, /home/ana"],
    ["/home/ana/.config", "holds or lies in /home/ana/.config/gh, which no run may read"],
    ["/repositories", "holds or lies in /repositories/shop.git, which no run may write"],
    ["kept", `holds or lies in ${resolve("kept/blog.git")}, which no run may write`],
    [resolve("kept"), `holds or lies in ${resolve("kept/blog.git")}, which no run may write`],
  ])(
    "says as the finding of the policy file that it opens %s to write, and what that would open",
    (path, why) => {
      const { folder, at } = folderWith({
        "shop.json": SHOP,
        "blog.json": BLOG,
        "open.yaml": `isolation:\n  writablePaths: ["${path}"]\n`,
      });
      const files = { dataDir: join(folder, "data"), policyFile: at("open.yaml") };
      const found = readFiles({ ...files, projectFiles: [at("shop.json"), at("blog.json")] }, MACHINE);
      expect(found.findings[2]).toMatchObject({
        name: "policy file",
        where: at("open.yaml"),
        status: "wrong",
        said: `writablePaths: ${path} cannot be opened to write: it is, ${why}.`,
      });
      expect(found.installed.isolation).toBeUndefined();
      expect(found.installed.projects.map((project) => project.id)).toEqual(["shop", "blog"]);
    },
  );

  it("says that a folder opened to write leads to a closed path, and writes no record of where it leads", () => {
    const { folder, at } = folderWith({ "shop.json": SHOP });
    symlinkSync("/repositories", at("cache"));
    writeFileSync(at("open.yaml"), `isolation:\n  writablePaths: ["${at("cache")}"]\n`);
    const files = { dataDir: join(folder, "data"), policyFile: at("open.yaml") };
    expect(readFiles({ ...files, projectFiles: [at("shop.json")] }, MACHINE).findings[1]).toMatchObject({
      status: "wrong",
      said: `writablePaths: ${at("cache")} cannot be opened to write: where links lead, it is, holds or lies in /repositories/shop.git, which no run may write.`,
    });
    expect(readFiles({ ...files, projectFiles: [] }, MACHINE).findings[1]).toMatchObject({ status: "ok" });
    expect(readdirSync(join(folder, "data"))).toEqual([]);
  });

  it("reads a policy that opens to write a folder where no project that is named has its repository", () => {
    const { folder, at } = folderWith({ "open.yaml": "isolation:\n  writablePaths: [/repositories]\n" });
    const found = read(folder, at("open.yaml"));
    expect(found.findings[1]).toMatchObject({ status: "ok", where: at("open.yaml") });
    expect(found.installed.isolation?.writablePaths).toEqual(["/repositories"]);
  });

  it("reads the home and the Node of this machine when it is told no other", () => {
    const { folder } = folderWith({});
    const { installed } = readFiles({
      dataDir: join(folder, "data"),
      projectFiles: [],
      policyFile: undefined,
    });
    expect(installed.isolation?.deniedReadPaths.some((path) => path.endsWith("/.ssh"))).toBe(true);
  });
});
