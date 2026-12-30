import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema, ProjectConfigSchema } from "@boros/application";
import { createRepository } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rehearseProjectsOnTheirTrunk } from "../trunk-rehearsals.ts";

const { whenBorosIsLookedFor } = vi.hoisted(() => ({ whenBorosIsLookedFor: { act: () => {} } }));

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
  startOf: () => {
    whenBorosIsLookedFor.act();
    return Promise.resolve(undefined);
  },
}));

const NEVER_TOLD = new Promise<never>(() => {});

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-rehearsals-held-")));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it.each([
  { folder: "a writable folder of the policy", moved: "store" },
  { folder: "the folder of the workspaces", moved: join("data", "workspaces") },
  { folder: "the folder of the evidence", moved: join("data", "evidence") },
])("is not started once $folder became a link while the project before was rehearsed", async ({ moved }) => {
  const dataDir = join(folder, "data");
  const changed = join(folder, moved);
  for (const made of [join(folder, "store"), join(dataDir, "workspaces"), join(dataDir, "evidence")])
    mkdirSync(made, { recursive: true });
  writeFileSync(join(dataDir, "run.lock"), JSON.stringify({ pid: 4_000_001, startedAt: "earlier" }));
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  const before = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  const next = { ...before, id: "blog", gates: [{ name: "check", command: ["true"] }] };
  const projects = [before, ProjectConfigSchema.parse(next)];
  const isolation = IsolationSchema.parse({ writablePaths: [join(folder, "store")] });

  let projectsBegun = 0;
  whenBorosIsLookedFor.act = () => {
    projectsBegun += 1;
    if (projectsBegun !== projects.length) return;
    renameSync(changed, join(folder, "elsewhere"));
    symlinkSync(join(folder, "elsewhere"), changed);
  };

  const findings = await rehearseProjectsOnTheirTrunk(dataDir, { projects, isolation }, NEVER_TOLD);
  expect(findings).toEqual([
    expect.objectContaining({ project: "shop", status: "absent" }),
    expect.objectContaining({
      project: "blog",
      status: "wrong",
      said: expect.stringMatching(/so no command is started\./),
    }),
  ]);
  expect(findings[1]?.said).toContain(`\n${changed}`);
});
