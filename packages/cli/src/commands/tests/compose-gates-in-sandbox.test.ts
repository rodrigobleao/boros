import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, GateSpecSchema, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { settingsFrom } from "../../installation/settings.ts";
import { fileOfKnownPlace } from "../../testing/known-places-bench.ts";
import { makeWorkspacesAndGates } from "../compose.ts";

const MACHINE = { home: "/home/ana", execPath: "/home/ana/.nodes/24/bin/node" };
const stream = StreamIdSchema.parse("stream-1");
const ref = { stream, id: EffectIdSchema.parse("round-1") };
const projects = ["shop", "blog"].map((id) =>
  ProjectConfigSchema.parse({ id, organization: "acme", repository: `/repositories/${id}.git` }),
);

const HeldSchema = z.object({
  filesystem: z.object({
    denyRead: z.array(z.string()),
    allowRead: z.array(z.string()),
    allowWrite: z.array(z.string()),
    denyWrite: z.array(z.string()),
  }),
});

let folder: string;
let dataDir: string;
let round: GateRequest;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-gates-in-sandbox-")));
  dataDir = join(folder, "data");
  const path = join(dataDir, "workspaces", "stream-1");
  for (const made of [path, join(dataDir, "evidence")]) mkdirSync(made, { recursive: true });
  round = {
    ref,
    workspace: { stream, path },
    repository: "/repositories/shop.git",
    gates: [GateSpecSchema.parse({ name: "lint", command: ["true"] })],
    environment: {},
  };
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function makeGates(isolation: Readonly<Record<string, unknown>> = {}) {
  const { isolation: isolationOfPolicy } = settingsFrom({ isolation });
  return makeWorkspacesAndGates({ dataDir, projects, isolationOfPolicy }, MACHINE).gates;
}

async function filesystemAskedForStartedGate(isolation: Readonly<Record<string, unknown>> = {}) {
  const gates = makeGates(isolation);
  await gates.runRound(round).catch(() => undefined);
  const settings = join(gates.folderOf(ref), "1-lint", "sandbox.json");
  return HeldSchema.parse(JSON.parse(readFileSync(settings, "utf8"))).filesystem;
}

describe("the gates of a data folder", () => {
  it("are held in a sandbox that closes the home of the machine and opens its Node", async () => {
    const filesystem = await filesystemAskedForStartedGate();
    expect(filesystem.denyRead).toEqual(
      expect.arrayContaining(["/home/ana", "/home/ana/.ssh", join(dataDir, "boros.db")]),
    );
    expect(filesystem.allowRead).toContain("/home/ana/.nodes/24");
  });

  it("are all kept from writing in the repository of any project and in the record of the places", async () => {
    const filesystem = await filesystemAskedForStartedGate();
    expect(new Set(filesystem.denyWrite)).toEqual(
      new Set([
        join(round.workspace.path, ".git"),
        join(dataDir, "known-places"),
        "/repositories/shop.git",
        "/repositories/blog.git",
      ]),
    );
  });

  it("may write where a relative path of the policy led from the workspace, by a link of the owner, when they were made", async () => {
    const shared = join(dataDir, "workspaces", "shared");
    const elsewhere = join(folder, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, shared);

    const filesystem = await filesystemAskedForStartedGate({ writablePaths: ["../shared"] });
    expect(filesystem.allowWrite).toEqual(expect.arrayContaining([shared, elsewhere]));
  });

  it.each([
    { linked: "workspaces", written: "stream-1" },
    { linked: "evidence", written: join("stream-1", "round-1", "1-lint", "tmp") },
  ])(
    "may write in the folder of the $linked where a link of the owner led when they were made",
    async ({ linked, written }) => {
      const elsewhere = join(folder, "elsewhere");
      renameSync(join(dataDir, linked), elsewhere);
      symlinkSync(elsewhere, join(dataDir, linked));

      const filesystem = await filesystemAskedForStartedGate();
      expect(filesystem.allowWrite).toEqual(
        expect.arrayContaining([join(dataDir, linked, written), join(elsewhere, written)]),
      );
    },
  );

  it("are not started once a run left a link beside its workspace, where a relative path of the policy leads", async () => {
    const gates = makeGates({ writablePaths: ["../shared"] });
    const shared = join(dataDir, "workspaces", "shared");
    symlinkSync(folder, shared);

    expect(await gates.runRound(round)).toMatchObject({
      kind: "could_not_run",
      detail: expect.stringContaining(`../shared: put the folder back at ${shared}, or`),
    });
  });

  it.each([
    { moved: "workspaces", named: join("workspaces", "stream-1") },
    { moved: "evidence", named: join("evidence", "stream-1", "round-1", "1-lint", "tmp") },
  ])(
    "are not started once the folder of the $moved is a link to where it was moved, after they were made",
    async ({ moved, named }) => {
      const gates = makeGates();
      const elsewhere = join(folder, "elsewhere");
      renameSync(join(dataDir, moved), elsewhere);
      symlinkSync(elsewhere, join(dataDir, moved));

      expect(await gates.runRound(round)).toEqual({
        kind: "could_not_run",
        gate: "lint",
        detail: `${join(dataDir, named)}: take away what is there and put the folder back, or, if you moved a folder above it, remove ${fileOfKnownPlace(dataDir, join(dataDir, moved))} and start boros again. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.`,
        indexInRound: 0,
        ranOutOfTime: false,
        times: [],
      });
    },
  );
});
