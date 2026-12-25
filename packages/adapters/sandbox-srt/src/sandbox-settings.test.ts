import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { type RoundToHold, sandboxFor } from "./sandbox.ts";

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
const repository = join(home, "project.git");
const patch = join(home, "workspaces", "stream-1.patch");
for (const folder of [workspace, keys, tools, cache]) mkdirSync(folder, { recursive: true });
symlinkSync(keys, keysByLink);

const isolation = IsolationSchema.parse({
  deniedReadPaths: [keys, secretInCache],
  readablePaths: [tools, keysByLink, nextToKeys],
  writablePaths: [cache, agentInKeys],
  protectedPaths: [repository],
});

const AskedSchema = z.object({
  filesystem: z.object({
    denyRead: z.array(z.string()),
    allowRead: z.array(z.string()),
    allowWrite: z.array(z.string()),
    denyWrite: z.array(z.string()),
  }),
});

let jobs = 0;
function askedOfTheRuntime(round: RoundToHold, env: Record<string, string> = {}) {
  const dir = join(root, "jobs", `job-${++jobs}`);
  mkdirSync(dir, { recursive: true });
  const spec = { program: "/usr/bin/true", args: [], cwd: workspace, env, timeoutMs: 1_000 };
  sandboxFor(isolation, home)(round)(spec, dir);
  const { filesystem } = AskedSchema.parse(JSON.parse(readFileSync(join(dir, "sandbox.json"), "utf8")));
  return { temp: join(dir, "tmp"), filesystem };
}

describe("what a gate asks of the sandbox runtime", () => {
  it("closes the home, then opens in it only the workspace, the temporary folder, the paths of the isolation and the patch", () => {
    const { temp, filesystem } = askedOfTheRuntime({ patch });
    expect(filesystem.denyRead).toEqual([home, keys, secretInCache]);
    expect(filesystem.allowRead).toEqual([workspace, temp, tools, nextToKeys, cache, patch]);
  });

  it("opens nothing that lies in a denied path, under its own name or through a link", () => {
    const { filesystem } = askedOfTheRuntime({ patch });
    expect(filesystem.allowRead).not.toContain(agentInKeys);
    expect(filesystem.allowRead).not.toContain(keysByLink);
    expect(filesystem.allowRead).not.toContain(keys);
  });

  it("opens no patch when the round names none, whatever a variable of the project says", () => {
    const { temp, filesystem } = askedOfTheRuntime({}, { BOROS_PATCH: join(home, "notes.txt") });
    expect(filesystem.allowRead).toEqual([workspace, temp, tools, nextToKeys, cache]);
    expect(filesystem.denyWrite).toEqual([join(workspace, ".git"), repository]);
  });

  it("writes where it wrote before, and never the patch, the link of the workspace or a protected path", () => {
    const { temp, filesystem } = askedOfTheRuntime({ patch });
    expect(filesystem.allowWrite).toEqual([workspace, temp, cache, agentInKeys]);
    expect(filesystem.denyWrite).toEqual([join(workspace, ".git"), patch, repository]);
  });
});
