import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsFrom } from "../../installation/settings.ts";
import { compose } from "../compose.ts";

const stream = StreamIdSchema.parse("stream-1");
const project = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  gates: [{ name: "lint", command: ["true"] }],
});
const container = { image: "acme/shop-gates:1", prepare: [] };

let folder: string;
let tree: string;
let patch: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-container-files-")));
  const exports = join(folder, "data", "workspaces", ".exports");
  tree = join(exports, "stream-1");
  patch = join(exports, "stream-1.patch");
  const programs = join(folder, "programs");
  for (const made of [tree, programs, join(folder, "elsewhere")]) mkdirSync(made, { recursive: true });
  writeFileSync(patch, "");
  writeFileSync(join(programs, "docker"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  vi.stubEnv("PATH", `${programs}:${process.env["PATH"] ?? ""}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

async function askForRoundInContainer() {
  const app = compose({ dataDir: join(folder, "data"), project, settings: settingsFrom({}) });
  try {
    return await app.gates.runRound({
      ref: { stream, id: EffectIdSchema.parse("round-1") },
      workspace: { stream, path: folder },
      repository: project.repository,
      gates: project.gates,
      environment: {},
      patch,
      inContainer: { container, tree },
    });
  } finally {
    await app.store.close();
  }
}

it.each([
  ["folder of files", () => tree],
  ["patch", () => patch],
])(
  "ends a round in a container as one that could not run, and names the %s, once that is a link",
  async (_, moved) => {
    rmSync(moved(), { recursive: true });
    symlinkSync(join(folder, "elsewhere"), moved());
    expect(await askForRoundInContainer()).toEqual({
      kind: "could_not_run",
      gate: "lint",
      detail: expect.stringMatching(/: take away what is there and .*, so no command is started\.$/),
      indexInRound: 0,
      ranOutOfTime: false,
      times: [],
    });
    expect(await askForRoundInContainer()).toMatchObject({
      detail: expect.stringContaining(`${moved()}: `),
    });
  },
);
