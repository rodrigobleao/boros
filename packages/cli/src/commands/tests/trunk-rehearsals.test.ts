import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { FindingSchema, type Installed, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFiles } from "../../installation/doctor-files.ts";
import { readEverythingButKnownPlaces, readEverythingIn } from "../../testing/everything-in.ts";
import { rehearseProjectsOnTheirTrunk } from "../trunk-rehearsals.ts";

const { startsOfLivingProcesses, whenLockIsTaken } = vi.hoisted(() => ({
  startsOfLivingProcesses: new Map<number, string>(),
  whenLockIsTaken: { act: () => {} },
}));

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => {
    whenLockIsTaken.act();
    return "now";
  },
  startOf: (pid: number) => Promise.resolve(startsOfLivingProcesses.get(pid)),
}));

const OTHER_HOLDER = { pid: 4_000_001, startedAt: "earlier" };
const NEVER_TOLD = new Promise<never>(() => {});
const ESCAPE = "\u001b";

const mayBeRefused = process.getuid?.() !== 0;

const gates = [{ name: "check", command: ["true"] }];

const NAME = "rehearsal of the gates";
const NOTHING_NAMED = "The project names no setup and no gate, so there is nothing to rehearse.";
const ABSENT = { name: NAME, status: "absent", seen: NOTHING_NAMED };
const REFUSED = {
  name: NAME,
  status: "wrong",
  seen: "The rehearsal could not work in the data folder.",
  advice:
    "Mend what the reason names: the user that runs boros has to be able to make, read and remove files in the data folder. Then ask for the rehearsal again.",
};

let folder: string;
let dataDir: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-trunk-rehearsals-")));
  dataDir = join(folder, "data");
  startsOfLivingProcesses.clear();
  startsOfLivingProcesses.set(process.pid, "now");
  whenLockIsTaken.act = () => {};
});

afterEach(() => {
  chmodSync(folder, 0o700);
  rmSync(folder, { recursive: true, force: true });
});

function projectNamed(id: string, more: object = {}): ProjectConfig {
  const repository = join(folder, `${id}.git`);
  mkdirSync(repository);
  writeFileSync(join(repository, "HEAD"), "ref: refs/heads/main\n");
  return ProjectConfigSchema.parse({ id, organization: "acme", repository, ...more });
}

function readInstallation(projects: readonly ProjectConfig[], policy = "{}"): Installed {
  const policyFile = join(folder, "policy.yaml");
  writeFileSync(policyFile, policy);
  const projectFiles = projects.map((project) => {
    const file = join(folder, `${project.id}.json`);
    writeFileSync(file, JSON.stringify(project));
    return file;
  });
  return readFiles({ dataDir, projectFiles, policyFile }).installed;
}

async function rehearse(installed: Installed, folderOfData = dataDir, told: Promise<unknown> = NEVER_TOLD) {
  const findings = await rehearseProjectsOnTheirTrunk(folderOfData, installed, told);
  for (const finding of findings) expect(FindingSchema.parse(finding)).toEqual(finding);
  return findings;
}

describe("a rehearsal whose policy could not be read", () => {
  it("rehearses nothing, makes nothing and says that how the gates would be held is not known", async () => {
    const installed = readInstallation([projectNamed("shop")], "isolation: { gates: ajar }");
    expect(installed.isolation).toBeUndefined();
    const before = readEverythingIn(folder);

    expect(await rehearse(installed)).toStrictEqual([
      {
        name: NAME,
        status: "wrong",
        seen: "The policy could not be read, so how the gates would be held is not known and nothing was rehearsed.",
        advice: "Correct the policy file, then ask for the rehearsal again.",
      },
    ]);
    expect(readEverythingIn(folder)).toEqual(before);
  });
});

describe("a rehearsal while another is under way", () => {
  const underWayIn = (pid: number) => ({
    name: NAME,
    status: "warn",
    seen: `Another rehearsal is under way in the data folder, in process ${pid}, so nothing was rehearsed.`,
    advice: "Wait until that process ends, then ask for the rehearsal again.",
  });

  it("names the process that is at it and touches nothing", async () => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, OTHER_HOLDER.startedAt);
    const installed = readInstallation([projectNamed("shop"), projectNamed("blog")]);
    mkdirSync(join(dataDir, "workspaces"), { recursive: true });
    writeFileSync(join(dataDir, "rehearsal.lock"), JSON.stringify(OTHER_HOLDER));
    const before = readEverythingIn(folder);

    expect(await rehearse(installed)).toStrictEqual([underWayIn(OTHER_HOLDER.pid)]);
    expect(readEverythingIn(folder)).toEqual(before);
  });

  it("is told so also when the other is of the same process, which ends as if it were alone", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    const [first, second] = await Promise.all([rehearse(installed), rehearse(installed)]);
    expect(first).toStrictEqual([{ ...ABSENT, project: "shop" }]);
    expect(second).toStrictEqual([underWayIn(process.pid)]);
    expect(readdirSync(dataDir)).toEqual(["known-places"]);
  });
});

describe("a rehearsal in a data folder that it cannot work in", () => {
  it("answers the reason when a file is there in its place, and leaves the file", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    writeFileSync(dataDir, "not a folder");
    expect(await rehearse(installed, relative(process.cwd(), dataDir))).toStrictEqual([
      { ...REFUSED, where: dataDir, said: expect.stringContaining("EEXIST") },
    ]);
    expect(readFileSync(dataDir, "utf8")).toBe("not a folder");
  });

  it.runIf(mayBeRefused)("answers the reason when the folder cannot be made", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    chmodSync(folder, 0o500);
    expect(await rehearse(installed)).toStrictEqual([
      { ...REFUSED, where: dataDir, said: expect.stringContaining("EACCES") },
    ]);
  });

  it.runIf(mayBeRefused)("answers the reason when it cannot tell whether a boros works there", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "run.lock"), "", { mode: 0o000 });
    expect(await rehearse(installed)).toStrictEqual([
      { ...REFUSED, where: dataDir, said: expect.stringContaining("EACCES") },
    ]);
    expect(readdirSync(dataDir).sort()).toEqual(["known-places", "run.lock"]);
  });

  it.runIf(mayBeRefused)("answers what it found and why a folder that it made could not go", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    whenLockIsTaken.act = () => chmodSync(folder, 0o500);
    expect(await rehearse(installed)).toStrictEqual([
      { ...ABSENT, project: "shop" },
      { ...REFUSED, where: dataDir, said: expect.stringContaining("EACCES") },
    ]);
    expect(readdirSync(dataDir)).toEqual(["known-places"]);
  });
});

describe("the data folder of a rehearsal", () => {
  it("keeps the record of the places alone when it was not there", async () => {
    const installed = readInstallation([projectNamed("shop"), projectNamed("blog")]);
    expect(await rehearse(installed, join(folder, "homes", "ana", "data"))).toStrictEqual([
      { ...ABSENT, project: "shop" },
      { ...ABSENT, project: "blog" },
    ]);
    const deep = join(folder, "homes", "ana", "data");
    expect(readEverythingButKnownPlaces(deep)).toEqual({});
    expect(readdirSync(join(deep, "known-places"))).not.toEqual([]);
  });

  it("holds the lock of the rehearsal while it lasts, and keeps the lock of a boros that is gone", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    const seen: string[][] = [];
    whenLockIsTaken.act = () => writeFileSync(join(dataDir, "run.lock"), JSON.stringify(OTHER_HOLDER));
    const lookAtFolder = vi.spyOn(startsOfLivingProcesses, "get").mockImplementation(() => {
      seen.push(readdirSync(dataDir).sort());
      return undefined;
    });
    expect(await rehearse(installed)).toStrictEqual([{ ...ABSENT, project: "shop" }]);
    lookAtFolder.mockRestore();
    expect(seen).toEqual([["known-places", "rehearsal.lock", "run.lock"]]);
    expect(readEverythingButKnownPlaces(dataDir)).toEqual({ "run.lock": JSON.stringify(OTHER_HOLDER) });
  });

  it("holds what it held when it was there, its empty folders included, and the record of the places", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    mkdirSync(join(dataDir, "workspaces", ".exports"), { recursive: true });
    mkdirSync(join(dataDir, "evidence"));
    writeFileSync(join(dataDir, "boros.db"), "the work");
    const before = readEverythingIn(folder);
    expect(await rehearse(installed)).toStrictEqual([{ ...ABSENT, project: "shop" }]);
    expect(readEverythingButKnownPlaces(folder)).toEqual(before);
  });

  it("stays, with nothing but the record of the places, when it was there and empty", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    mkdirSync(dataDir);
    expect(await rehearse(installed)).toStrictEqual([{ ...ABSENT, project: "shop" }]);
    expect(readdirSync(dataDir)).toEqual(["known-places"]);
  });

  it("keeps a file that something else wrote there meanwhile, and the folders above it", async () => {
    const installed = readInstallation([projectNamed("shop")]);
    const deep = join(folder, "homes", "data");
    whenLockIsTaken.act = () => writeFileSync(join(deep, "notes.txt"), "of the owner");
    expect(await rehearse(installed, deep)).toStrictEqual([{ ...ABSENT, project: "shop" }]);
    expect(readEverythingButKnownPlaces(join(folder, "homes"))).toEqual({
      data: "a folder",
      "data/notes.txt": "of the owner",
    });
  });
});

describe("the projects that a rehearsal had not come to when it was told to stop", () => {
  const notBegun = {
    name: NAME,
    status: "warn",
    seen: "The rehearsal was told to stop before it came to this project, so nothing of the project was rehearsed.",
    advice: "Ask for the rehearsal again.",
  };

  it("are each said to be not begun, whatever they are, and nothing of them is touched", async () => {
    const blog = projectNamed("blog", { gates });
    rmSync(blog.repository, { recursive: true });
    const installed = readInstallation([projectNamed("shop", { gates }), blog, projectNamed("wiki")]);
    const before = readEverythingIn(folder);
    const findings = await rehearse(installed, dataDir, Promise.resolve());
    expect(findings).toStrictEqual(["shop", "blog", "wiki"].map((project) => ({ ...notBegun, project })));
    expect(readEverythingButKnownPlaces(folder)).toEqual({ ...before, data: "a folder" });
  });

  it("are left alone also when the order comes while a boros is looked for, which is not asked again", async () => {
    const installed = readInstallation([projectNamed("shop", { gates }), projectNamed("blog", { gates })]);
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "run.lock"), JSON.stringify(OTHER_HOLDER));
    const before = readEverythingIn(folder);
    const { promise: told, resolve: tell } = Promise.withResolvers<void>();
    const lookForBoros = vi.spyOn(startsOfLivingProcesses, "get").mockImplementation(() => {
      tell();
      return undefined;
    });
    expect(await rehearse(installed, dataDir, told)).toStrictEqual([
      { ...notBegun, project: "shop" },
      { ...notBegun, project: "blog" },
    ]);
    expect(lookForBoros.mock.calls).toEqual([[OTHER_HOLDER.pid]]);
    lookForBoros.mockRestore();
    expect(readEverythingButKnownPlaces(folder)).toEqual(before);
  });
});

describe("a rehearsal of a project whose repository is not there", () => {
  const missing = {
    name: NAME,
    project: "shop",
    status: "wrong",
    seen: "No workspace of the trunk could be made, so nothing was rehearsed.",
    advice:
      "No stream gets past its gates while this lasts. Mend what the reason names, then rehearse again.",
  };

  it("makes nothing where the repository of a project is not there", async () => {
    const shop = projectNamed("shop", { gates });
    rmSync(join(shop.repository, "HEAD"));
    const installed = readInstallation([shop, projectNamed("blog")]);
    const before = readEverythingIn(folder);
    expect(await rehearse(installed)).toStrictEqual([
      { ...missing, said: `The reason:\nThere is no bare repository at ${shop.repository}.` },
      { ...ABSENT, project: "blog" },
    ]);
    expect(readEverythingButKnownPlaces(folder)).toEqual({ ...before, data: "a folder" });
  });

  it("says the reason in lines that command no terminal", async () => {
    const repository = join(folder, `${ESCAPE}[31mred${ESCAPE}[0m\u0007.git`);
    const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, gates });
    expect(await rehearse(readInstallation([project]))).toStrictEqual([
      { ...missing, said: `The reason:\nThere is no bare repository at ${join(folder, "red.git")}.` },
    ]);
  });
});
