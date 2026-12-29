import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type GateRequest,
  GateSpecSchema,
  type Isolation,
  ProjectConfigSchema,
  type Troubles,
} from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "@boros/workspace-git/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { settingsFrom } from "../../installation/settings.ts";
import { makeWorkspacesAndGates } from "../compose.ts";

const root = mkdtempSync(join(tmpdir(), "boros-workspaces-and-gates-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const MACHINE = { home: "/home/ana", execPath: "/home/ana/.nodes/24/bin/node" };
const shop = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
});
const blog = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
});
const projects = [shop, blog];
const stream = StreamIdSchema.parse("stream-1");
const ref = { stream, id: EffectIdSchema.parse("round-1") };

let cases = 0;
let folder: string;
let dataDir: string;
beforeEach(() => {
  folder = join(root, `case-${++cases}`);
  dataDir = join(folder, "data");
  mkdirSync(folder);
});

function isolationWritten(isolation: Readonly<Record<string, unknown>> = {}): Isolation {
  return settingsFrom({ isolation }).isolation;
}

function makeOnChosenMachine(isolationOfPolicy: Isolation) {
  return makeWorkspacesAndGates({ dataDir, projects, isolationOfPolicy }, MACHINE);
}

const HeldSchema = z.object({
  filesystem: z.object({
    denyRead: z.array(z.string()),
    allowRead: z.array(z.string()),
    denyWrite: z.array(z.string()),
  }),
});

async function folderOfGateInStoppedRound(
  isolationOfPolicy: Isolation,
  inContainer?: GateRequest["inContainer"],
): Promise<string> {
  const { gates } = makeOnChosenMachine(isolationOfPolicy);
  const request: GateRequest = {
    ref,
    workspace: { stream, path: "/workspaces/stream-1" },
    repository: "/repositories/shop.git",
    gates: [GateSpecSchema.parse({ name: "lint", command: ["lint-the-shop"] })],
    environment: {},
    ...(inContainer === undefined ? {} : { inContainer }),
  };
  const folder = join(dataDir, "evidence", "stream-1", "round-1", "1-lint");
  await gates.stop(ref);
  await expect(gates.runRound(request)).rejects.toThrow(
    `The round was stopped before the gate lint started. Its folder is ${folder}.`,
  );
  return folder;
}

describe("the isolation that the workspaces and the gates of a data folder are held by", () => {
  it("opens to read the installation of the Node that lies under the home, and nothing else", () => {
    const { isolation } = makeOnChosenMachine(isolationWritten());
    expect(isolation.readablePaths).toEqual(["/home/ana/.nodes/24"]);
  });

  it("denies the secrets of the home and the database of the data folder", () => {
    const { isolation } = makeOnChosenMachine(isolationWritten());
    expect(isolation.deniedReadPaths).toEqual(
      expect.arrayContaining([
        "/home/ana/.ssh",
        "/home/ana/.aws",
        "/home/ana/.config/gh",
        "/home/ana/.claude/.credentials.json",
        join(dataDir, "boros.db"),
        join(dataDir, "boros.db-wal"),
        join(dataDir, "boros.db-shm"),
        join(dataDir, "backups"),
      ]),
    );
  });

  it("protects from writes the repository of every project that is given", () => {
    const { isolation } = makeOnChosenMachine(isolationWritten());
    expect(isolation.protectedPaths).toEqual(["/repositories/shop.git", "/repositories/blog.git"]);
  });

  it("keeps what the policy says beside what the machine and the projects add", () => {
    const isolationOfPolicy = isolationWritten({
      readablePaths: ["/home/ana/.pyenv"],
      writablePaths: ["/cache"],
      deniedReadPaths: ["/srv/keys"],
      protectedPaths: ["/srv/kept"],
      allowedDomains: ["registry.npmjs.org"],
      localPorts: true,
      gates: "open",
    });
    const { isolation } = makeOnChosenMachine(isolationOfPolicy);
    expect(isolation).toEqual({
      readablePaths: ["/home/ana/.nodes/24", "/home/ana/.pyenv"],
      writablePaths: ["/cache"],
      deniedReadPaths: expect.arrayContaining(["/home/ana/.ssh", "/srv/keys"]),
      protectedPaths: ["/srv/kept", "/repositories/shop.git", "/repositories/blog.git"],
      allowedDomains: ["registry.npmjs.org"],
      localPorts: true,
      gates: "open",
    });
  });

  it("is the one of this machine when no other is named", () => {
    const nodeOfThisProcess = process.execPath;
    vi.stubEnv("HOME", "/home/ana");
    process.execPath = "/home/ana/.nodes/24/bin/node";
    try {
      const { isolation } = makeWorkspacesAndGates({
        dataDir,
        projects,
        isolationOfPolicy: isolationWritten(),
      });
      expect(isolation.readablePaths).toEqual(["/home/ana/.nodes/24"]);
      expect(isolation.deniedReadPaths).toContain("/home/ana/.ssh");
    } finally {
      process.execPath = nodeOfThisProcess;
    }
  });
});

describe("the gates of a data folder", () => {
  it("keep the evidence of a round in the evidence folder of the data folder", () => {
    const { gates } = makeOnChosenMachine(isolationWritten());
    expect(gates.folderOf(ref)).toBe(join(dataDir, "evidence", "stream-1", "round-1"));
  });

  it("are made with no data folder and no database, and make neither", () => {
    makeOnChosenMachine(isolationWritten());
    expect(existsSync(dataDir)).toBe(false);
  });

  it("tell where they are told to of a temporary folder that they could not remove", async () => {
    vi.stubEnv("TMPDIR", folder);
    const folderOfGate = join(dataDir, "evidence", "stream-1", "round-1", "1-lint");
    mkdirSync(folderOfGate, { recursive: true });
    const digest = createHash("sha256").update(folderOfGate).digest("hex").slice(0, 16);
    const inItsPlace = join(folder, `boros-${digest}`);
    symlinkSync(dataDir, inItsPlace);
    const troubles = new RecordedTroubles();
    const isolationOfPolicy = isolationWritten();
    const { gates } = makeWorkspacesAndGates({ dataDir, projects, isolationOfPolicy, troubles }, MACHINE);

    await gates.stop(ref);
    expect(troubles.told).toEqual([
      {
        about: "the temporary folders of the round round-1 of the stream stream-1",
        wrong: [expect.stringContaining(inItsPlace)],
      },
    ]);
  });

  it("are held in a sandbox that closes the home of the machine and opens its Node", async () => {
    const dir = await folderOfGateInStoppedRound(isolationWritten());
    const { filesystem } = HeldSchema.parse(JSON.parse(readFileSync(join(dir, "sandbox.json"), "utf8")));
    expect(filesystem.denyRead).toEqual(
      expect.arrayContaining(["/home/ana", "/home/ana/.ssh", join(dataDir, "boros.db")]),
    );
    expect(filesystem.allowRead).toContain("/home/ana/.nodes/24");
  });

  it("are all kept from writing in the repository of any project", async () => {
    const dir = await folderOfGateInStoppedRound(isolationWritten());
    const { filesystem } = HeldSchema.parse(JSON.parse(readFileSync(join(dir, "sandbox.json"), "utf8")));
    expect(new Set(filesystem.denyWrite)).toEqual(
      new Set(["/workspaces/stream-1/.git", "/repositories/shop.git", "/repositories/blog.git"]),
    );
  });

  it("are asked as they are, in no sandbox, when the policy says they run open", async () => {
    const dir = await folderOfGateInStoppedRound(isolationWritten({ gates: "open" }));
    expect(existsSync(join(dir, "sandbox.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, "command.json"), "utf8"))).toMatchObject({
      program: "lint-the-shop",
      args: [],
    });
  });

  it.each(["sandboxed", "open"])(
    "run in the container that a project names, and not in a sandbox, when those of the others are %s",
    async (gates) => {
      const programs = join(folder, "programs");
      mkdirSync(programs);
      writeFileSync(join(programs, "docker"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      vi.stubEnv("PATH", `${programs}:${process.env["PATH"] ?? ""}`);
      const tree = join(folder, "tree");
      const container = { image: "acme/shop-gates:1", prepare: [] };

      const dir = await folderOfGateInStoppedRound(isolationWritten({ gates }), { container, tree });

      expect(JSON.parse(readFileSync(join(dir, "container.json"), "utf8"))).toMatchObject({
        image: "acme/shop-gates:1",
        tree,
        command: ["lint-the-shop"],
      });
      expect(existsSync(join(dir, "sandbox.json"))).toBe(false);
    },
  );
});

describe("the workspaces of a data folder, with real git", () => {
  it("leave a lock on what a repository shares only when told that another boros may be at work", async () => {
    const repository = await createRepository(folder, { "README.md": "A shop.\n" });
    const project = ProjectConfigSchema.parse({ ...shop, repository });
    const lock = join(repository, "packed-refs.lock");
    writeFileSync(lock, "");
    const toWorkIn = { dataDir, projects: [project], isolationOfPolicy: isolationWritten() };

    const beside = makeWorkspacesAndGates({ ...toWorkIn, otherBoros: "may be at work" }, MACHINE);
    await beside.workspaces.trunkHead(project);
    expect(existsSync(lock)).toBe(true);
    await makeWorkspacesAndGates(toWorkIn, MACHINE).workspaces.trunkHead(project);
    expect(existsSync(lock)).toBe(false);
  });

  it("lie in the workspaces folder of the data folder, and tell their troubles where they are told to", async () => {
    const repository = await createRepository(folder, { "README.md": "A shop.\n" });
    const remote = await createRemote(folder, repository);
    const project = ProjectConfigSchema.parse({ ...shop, repository, remote: { url: remote } });
    const told: [string, readonly string[]][] = [];
    const troubles: Troubles = { tell: ({ about }, wrong) => told.push([about, wrong]) };
    const { workspaces } = makeWorkspacesAndGates(
      { dataDir, projects: [project], isolationOfPolicy: isolationWritten(), troubles },
      MACHINE,
    );
    const start = await commitAt(remote, "main");

    const { path } = await workspaces.prepare(project, stream);
    expect(path).toBe(join(dataDir, "workspaces", "stream-1"));
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
    expect(told).toEqual([]);

    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");
    await workspaces.prepare(project, StreamIdSchema.parse("stream-2"));
    execFileSync("git", ["--git-dir", remote, "update-ref", "refs/heads/main", start], { stdio: "pipe" });
    await workspaces.prepare(project, StreamIdSchema.parse("stream-3"));

    expect(told).toEqual([
      [
        "the remote of the project shop",
        [
          `The branch main of the remote was moved back, behind where boros knew it to be: the trunk main of boros was at ${theirs} and follows it to ${start} now, and sends nothing there.`,
        ],
      ],
      ["the remote of the project shop", []],
    ]);
  });
});
