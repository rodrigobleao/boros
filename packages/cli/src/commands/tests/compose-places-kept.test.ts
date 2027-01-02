import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, ProjectConfigSchema, runUntilIdle } from "@boros/application";
import { oneStep, plan, statusOf, tell, testApplication } from "@boros/application/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { settingsFrom } from "../../installation/settings.ts";
import { stopAll } from "../../installation/stop.ts";
import { fileOfKnownPlace } from "../../testing/known-places-bench.ts";
import { compose } from "../compose.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const stream = StreamIdSchema.parse("stream-1");
const gates = [{ name: "lint", command: ["true"] }];
const project = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  gates,
});
const HeldSchema = z.object({ filesystem: z.object({ allowWrite: z.array(z.string()) }) });

let folder: string;
let dataDir: string;
let store: string;
let elsewhere: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-places-kept-")));
  dataDir = join(folder, "data");
  store = join(folder, "store");
  elsewhere = join(folder, "elsewhere");
  for (const made of [store, elsewhere, join(dataDir, "workspaces", "stream-1")])
    mkdirSync(made, { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

async function withNextBoros<Answer>(
  use: (app: ReturnType<typeof compose>) => Promise<Answer>,
  opened = [store],
): Promise<Answer> {
  const settings = settingsFrom({ isolation: { writablePaths: opened } });
  const app = compose({ dataDir, project, settings });
  try {
    return await use(app);
  } finally {
    await app.store.close();
  }
}

let rounds = 0;
function nextRound(more: Partial<GateRequest> = {}): GateRequest {
  return {
    ref: { stream, id: EffectIdSchema.parse(`round-${++rounds}`) },
    workspace: { stream, path: join(dataDir, "workspaces", "stream-1") },
    repository: project.repository,
    gates: project.gates,
    environment: {},
    ...more,
  };
}

function askNextBorosForGate(opened?: string[], more?: Partial<GateRequest>) {
  return withNextBoros(async (app) => app.gates.runRound(nextRound(more)), opened);
}

async function foldersOpenedByNextBoros(opened?: string[]): Promise<readonly string[]> {
  const request = nextRound();
  return withNextBoros(async (app) => {
    await app.gates.runRound(request).catch(() => undefined);
    const settings = join(dataDir, "evidence", stream, request.ref.id, "1-lint", "sandbox.json");
    return HeldSchema.parse(JSON.parse(readFileSync(settings, "utf8"))).filesystem.allowWrite;
  }, opened);
}

function putLinkInPlaceOf(path: string, target = elsewhere): void {
  rmSync(path, { recursive: true, force: true });
  symlinkSync(target, path);
}

function recordOf(name: string): string {
  return fileOfKnownPlace(dataDir, name);
}

function refusalOf(name: string, place = name) {
  return {
    kind: "could_not_run",
    gate: "lint",
    detail: `${name}: put the folder back at ${place}, or, if you moved it, name its real path in the policy, or remove ${recordOf(name)} to keep the old name, and start boros again. It no longer leads there, as it did when boros first saw that name, so no command is started.`,
    indexInRound: 0,
    ranOutOfTime: false,
    times: [],
  };
}

const startNothing = async () => {};

describe("a folder that became a link between two starts of boros", () => {
  beforeEach(async () => {
    await withNextBoros(startNothing);
    putLinkInPlaceOf(store);
  });

  it("starts no gate of the next boros, which names the folder, what to do and the record to remove", async () => {
    expect(await askNextBorosForGate()).toEqual(refusalOf(store));
    expect(await askNextBorosForGate()).toEqual(refusalOf(store));
  });

  it("is handed to the runs of the next boros with the place it had, and with the record to remove", async () => {
    const { places, recordOfPlaces } = await withNextBoros(async (app) => app.knownPlaces);
    expect(places).toMatchObject({
      [store]: store,
      [join(dataDir, "workspaces")]: join(dataDir, "workspaces"),
    });
    expect(recordOfPlaces[store]).toBe(recordOf(store));
  });

  it("costs the stream no attempt: it waits for its owner, and enters the trunk with its first run once the gates start", async () => {
    await withNextBoros(async ({ gates: held }) => {
      const app = { ...testApplication({ project }), gates: held };
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      expect(app.world.requests.map(({ purpose, attempt }) => [purpose, attempt])).toEqual([
        ["implement", 1],
      ]);
      expect(await statusOf(app, stream)).toMatchObject({
        status: "parked",
        reason: "could_not_run",
        detail: expect.stringContaining(`${store}: put the folder back at ${store}`),
      });

      const withFolderPutBack = { ...app, gates: app.world };
      await tell(withFolderPutBack, stream, { type: "ResumeStream" });
      await runUntilIdle(withFolderPutBack);
      expect((await statusOf(app, stream)).status).toBe("merged");
      const runs = app.world.requests.filter(({ purpose }) => purpose === "implement");
      expect(runs.map(({ attempt }) => attempt)).toEqual([1]);
    });
  });

  it("is opened again once the owner put a folder back, or removed the record to take the link as it is", async () => {
    rmSync(recordOf(store));
    expect(await foldersOpenedByNextBoros()).toEqual(expect.arrayContaining([store, elsewhere]));
    unlinkSync(store);
    expect(await askNextBorosForGate()).toEqual(refusalOf(store, elsewhere));
    rmSync(recordOf(store));
    mkdirSync(store);
    const opened = await foldersOpenedByNextBoros();
    expect(opened).toContain(store);
    expect(opened).not.toContain(elsewhere);
  });

  it("is opened by its real path, which is a new name of the policy", async () => {
    expect(await foldersOpenedByNextBoros([elsewhere])).toContain(elsewhere);
  });

  it("lets the status be told and all be stopped", async () => {
    expect(await withNextBoros((app) => listLinesOfProjectStatus(app, project))).toEqual([
      "0 under way, 0 merged in the last 24 hours",
    ]);
    expect(await stopAll(dataDir)).toEqual({ worker: false, jobs: 0 });
  });
});

describe("the folders of boros itself between two starts", () => {
  it("start no gate once the owner moved them, until the record that is named is removed", async () => {
    await withNextBoros(startNothing);
    const workspaces = join(dataDir, "workspaces");
    renameSync(workspaces, join(folder, "moved"));
    symlinkSync(join(folder, "moved"), workspaces);
    expect(await askNextBorosForGate()).toMatchObject({
      kind: "could_not_run",
      detail: `${join(workspaces, "stream-1")}: take away what is there and put the folder back, or, if you moved a folder above it, remove ${recordOf(workspaces)} and start boros again. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.`,
    });
    rmSync(recordOf(workspaces));
    expect(await foldersOpenedByNextBoros()).toContain(join(folder, "moved", "stream-1"));
  });
});

describe("a folder that was not there when the policy named it", () => {
  beforeEach(async () => {
    rmSync(store, { recursive: true });
    await withNextBoros(startNothing);
  });

  it("is opened by the next boros once it is a folder", async () => {
    mkdirSync(store);
    expect(await foldersOpenedByNextBoros()).toContain(store);
  });

  it("starts no gate of the next boros once it is a link", async () => {
    putLinkInPlaceOf(store);
    expect(await askNextBorosForGate()).toEqual(refusalOf(store));
  });
});

it("opens a path through a link that was there from the beginning, by both names, at every start", async () => {
  const link = join(folder, "link");
  symlinkSync(folder, link);
  const through = join(link, "store");
  for (const _start of ["first", "second"])
    expect(await foldersOpenedByNextBoros([through])).toEqual(expect.arrayContaining([through, store]));
});

describe("a record that cannot be read", () => {
  const named = () => ({
    kind: "could_not_run",
    detail: expect.stringContaining(`${recordOf(store)}: mend this file, or see that ${store} leads`),
  });
  beforeEach(async () => {
    await withNextBoros(startNothing);
    writeFileSync(recordOf(store), "{");
  });

  it("starts no gate held in the sandbox, names the file, and keeps what the gate would have run", async () => {
    const { ref } = nextRound();
    expect(await askNextBorosForGate([store], { ref })).toMatchObject(named());
    const command = join(dataDir, "evidence", stream, ref.id, "1-lint", "command.json");
    expect(JSON.parse(readFileSync(command, "utf8"))).toMatchObject({ program: "true", args: [] });
  });

  it("hands no place to the runs, whose folders then have to be where their names say", async () => {
    expect(await withNextBoros(async (app) => app.knownPlaces)).toEqual({ places: {}, recordOfPlaces: {} });
  });

  it("starts no gate held in a container either", async () => {
    const programs = join(folder, "programs");
    mkdirSync(programs);
    writeFileSync(join(programs, "docker"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${programs}:${process.env["PATH"] ?? ""}`);
    const container = { image: "acme/shop-gates:1", prepare: [] };
    const inContainer = { container, tree: join(folder, "tree") };
    expect(await askNextBorosForGate([store], { inContainer })).toMatchObject(named());
  });

  it("lets the status be told and all be stopped, also when the folder has changed", async () => {
    putLinkInPlaceOf(store, "/");
    expect(await withNextBoros((app) => listLinesOfProjectStatus(app, project))).toEqual([
      "0 under way, 0 merged in the last 24 hours",
    ]);
    expect(await stopAll(dataDir)).toEqual({ worker: false, jobs: 0 });
  });
});

it("keeps boros from being made when a folder of the policy is a link to a closed path, and names it", async () => {
  putLinkInPlaceOf(store, "/repositories");
  await expect(withNextBoros(startNothing)).rejects.toThrow(
    `${store} cannot be opened to write: where links lead, it is, holds or lies in /repositories/shop.git, which no run may write.`,
  );
  expect(existsSync(recordOf(store))).toBe(false);
});
