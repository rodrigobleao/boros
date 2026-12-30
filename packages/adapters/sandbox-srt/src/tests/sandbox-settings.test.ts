import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { type RoundToHold, sandboxFor } from "../sandbox.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-settings-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const workspace = join(home, "workspace");
const keys = join(home, ".ssh");
const keysByLink = join(home, "keys");
const nextToKeys = join(home, ".ssh-tools");
const tools = join(home, "tools");
const cache = join(home, "cache");
const secretInCache = join(cache, "secret");
const agentInKeys = join(keys, "agent");
const evidence = join(home, "evidence");
const evidenceByLink = join(home, "evidence-by-link");
const repositories = join(home, "repositories");
const repositoriesByLink = join(home, "repositories-by-link");
const repository = join(repositories, "shop.git");
const secretInRepository = join(repository, "secret");
const protectedRepository = join(repositories, "books.git");
const repositoryInKeys = join(keys, "shop.git");
const patch = join(home, "workspaces", "stream-1.patch");
for (const folder of [workspace, evidence, repository, repositoryInKeys, tools, cache])
  mkdirSync(folder, { recursive: true });
symlinkSync(keys, keysByLink);
symlinkSync(evidence, evidenceByLink);
symlinkSync(repositories, repositoriesByLink);

const isolationThatOpensNothingToWrite = IsolationSchema.parse({
  deniedReadPaths: [keys, secretInCache, secretInRepository],
  readablePaths: [tools, keysByLink, nextToKeys],
  protectedPaths: [protectedRepository],
});
const isolation = { ...isolationThatOpensNothingToWrite, writablePaths: [cache, agentInKeys] };

const AskedSchema = z.object({
  filesystem: z.object({
    denyRead: z.array(z.string()),
    allowRead: z.array(z.string()),
    allowWrite: z.array(z.string()),
    denyWrite: z.array(z.string()),
  }),
});

let jobs = 0;
type Asked = {
  readonly round?: Partial<RoundToHold>;
  readonly env?: Record<string, string>;
  readonly evidence?: string;
  readonly platform?: NodeJS.Platform;
};
function askedOfTheRuntime({ round, env = {}, evidence: above = evidence, platform }: Asked = {}) {
  const dir = join(above, `job-${++jobs}`);
  const spec = { program: "/usr/bin/true", args: [], cwd: workspace, env, timeoutMs: 1_000 };
  const held = sandboxFor(isolation, home, platform)({ repository, ...round })(spec, dir);
  held.makeFolderReady?.();
  const { program, args } = held;
  const { filesystem } = AskedSchema.parse(JSON.parse(readFileSync(join(dir, "sandbox.json"), "utf8")));
  const settings = join(dir, "sandbox.json");
  return { dir, temp: join(dir, "tmp"), filesystem, program, args, settings };
}

describe("what a gate asks of the sandbox runtime", () => {
  it.each([
    { localPorts: false, ofPorts: {} },
    { localPorts: true, ofPorts: { allowLocalBinding: true } },
  ])(
    "reaches only the hosts of the isolation, and binds ports when that is $localPorts",
    ({ localPorts, ofPorts }) => {
      const dir = join(evidence, `job-${++jobs}`);
      const spec = { program: "/usr/bin/true", args: [], cwd: workspace, env: {}, timeoutMs: 1_000 };
      const opened = { ...isolation, allowedDomains: ["registry.npmjs.org"], localPorts };
      sandboxFor(opened, home)({ repository })(spec, dir).makeFolderReady?.();
      expect(JSON.parse(readFileSync(join(dir, "sandbox.json"), "utf8"))).toMatchObject({
        filesystem: {},
        network: { allowedDomains: ["registry.npmjs.org"], deniedDomains: [], ...ofPorts },
      });
      expect(readFileSync(join(dir, "sandbox.json"), "utf8").includes("allowLocalBinding")).toBe(localPorts);
    },
  );

  it("starts the command line of the runtime with the settings of its job and the command as one text", () => {
    const { program, args, settings } = askedOfTheRuntime({ round: { patch } });
    expect(program).toBe(process.execPath);
    expect(args).toEqual([
      expect.stringMatching(/sandbox-runtime\/dist\/cli\.js$/),
      "--settings",
      settings,
      "-c",
      expect.stringContaining("'/usr/bin/true'"),
    ]);
  });

  it("closes the home, then opens in it only the workspace, the folder of its job, the repository of its project, the paths of the isolation and the patch", () => {
    const { dir, filesystem } = askedOfTheRuntime({ round: { patch }, platform: "darwin" });
    expect(filesystem.denyRead).toEqual([home, keys, secretInCache, secretInRepository]);
    expect(filesystem.allowRead).toEqual([workspace, dir, repository, tools, nextToKeys, cache, patch]);
  });

  it("denies the temporary folder on Linux, and there only, so that it is bound to write above the folder of the job", () => {
    const closed = [home, keys, secretInCache, secretInRepository];
    const onLinux = askedOfTheRuntime({ platform: "linux" });
    expect(onLinux.filesystem.denyRead).toEqual([...closed, onLinux.temp]);
    expect(onLinux.filesystem.allowRead).toContain(onLinux.dir);
    expect(onLinux.filesystem.allowWrite).toContain(onLinux.temp);
    const here = askedOfTheRuntime();
    expect(here.filesystem.denyRead).toEqual(process.platform === "linux" ? [...closed, here.temp] : closed);
  });

  it("opens nothing that lies in a denied path, under its own name or through a link", () => {
    const { filesystem } = askedOfTheRuntime({ round: { patch } });
    expect(filesystem.allowRead).not.toContain(agentInKeys);
    expect(filesystem.allowRead).not.toContain(keysByLink);
    expect(filesystem.allowRead).not.toContain(keys);
  });

  it("opens no repository that lies in a denied path, under its own name or through a link, and still keeps it from being written", () => {
    const byItsName = askedOfTheRuntime({ round: { repository: repositoryInKeys } });
    const opened = [workspace, byItsName.dir, tools, nextToKeys, cache];
    expect(byItsName.filesystem.allowRead).toEqual(opened);
    expect(byItsName.filesystem.denyWrite).toContain(repositoryInKeys);

    const throughALink = askedOfTheRuntime({ round: { repository: join(keysByLink, "shop.git") } });
    expect(throughALink.filesystem.allowRead).toEqual([
      workspace,
      throughALink.dir,
      tools,
      nextToKeys,
      cache,
    ]);
    expect(throughALink.filesystem.denyWrite).toContain(repositoryInKeys);
  });

  it("does not open the folder of a job that lies in a denied path, and leaves its temporary folder to write", () => {
    const { dir, temp, filesystem } = askedOfTheRuntime({ evidence: join(keys, "evidence") });
    expect(filesystem.allowRead).toEqual([workspace, repository, tools, nextToKeys, cache]);
    expect(filesystem.allowWrite).toEqual([workspace, temp, cache, agentInKeys]);
    expect(filesystem.denyWrite).not.toContain(dir);
  });

  it("gives both names of a job and of a repository that are reached through a link", () => {
    const named = join(repositoriesByLink, "shop.git");
    const { dir, filesystem } = askedOfTheRuntime({
      round: { repository: named },
      evidence: evidenceByLink,
    });
    const really = join(evidence, `job-${jobs}`);
    expect(filesystem.allowRead).toEqual([
      ...[workspace, dir, really, named, repository],
      ...[tools, nextToKeys, cache],
    ]);
    expect(filesystem.denyWrite).toEqual([join(workspace, ".git"), named, repository, protectedRepository]);
  });

  it("opens nothing that the link of the workspace names, which an agent may have written anew", () => {
    writeFileSync(join(workspace, ".git"), `gitdir: ${join(protectedRepository, "worktrees", "stream-1")}\n`);
    const { dir, filesystem } = askedOfTheRuntime();
    expect(filesystem.allowRead).toEqual([workspace, dir, repository, tools, nextToKeys, cache]);
  });

  it("opens no patch when the round names none, whatever a variable of the project says", () => {
    const { dir, filesystem } = askedOfTheRuntime({ env: { BOROS_PATCH: join(home, "notes.txt") } });
    expect(filesystem.allowRead).toEqual([workspace, dir, repository, tools, nextToKeys, cache]);
    expect(filesystem.denyWrite).toEqual([join(workspace, ".git"), repository, protectedRepository]);
  });

  it("writes in its temporary folder and not in the rest of the folder of its job, and never the repository, the patch, the link of the workspace or a protected path", () => {
    const { temp, filesystem } = askedOfTheRuntime({ round: { patch } });
    expect(filesystem.allowWrite).toEqual([workspace, temp, cache, agentInKeys]);
    expect(filesystem.denyWrite).toEqual([join(workspace, ".git"), repository, patch, protectedRepository]);
  });

  it("never writes the repository of its project, also inside a folder that the isolation lets it write", () => {
    const inCache = join(cache, "shop.git");
    const { filesystem } = askedOfTheRuntime({ round: { repository: inCache } });
    expect(filesystem.allowWrite).toContain(cache);
    expect(filesystem.denyWrite).toEqual([join(workspace, ".git"), inCache, protectedRepository]);
  });
});
