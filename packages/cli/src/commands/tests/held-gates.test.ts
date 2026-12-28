import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type GateRequest,
  GateSpecSchema,
  type ProjectConfig,
  ProjectConfigSchema,
} from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { EVIDENCE_FOLDER } from "../../constants.ts";
import { settingsFrom } from "../../installation/settings.ts";
import { compose } from "../compose.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-held-gates-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const workspace = join(folder, "workspace");
mkdirSync(workspace);
const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository: "/nowhere.git" });
const another = ProjectConfigSchema.parse({
  id: "books",
  organization: "acme",
  repository: "/elsewhere.git",
});
const stream = StreamIdSchema.parse("stream-1");
const PathsSchema = z.array(z.string());
const AskedSchema = z.object({
  filesystem: z.object({ denyRead: PathsSchema, allowRead: PathsSchema, denyWrite: PathsSchema }),
});

let rounds = 0;
async function settingsFileOfAGate(
  gates: "sandboxed" | "open",
  served: ProjectConfig = project,
): Promise<string> {
  const dataDir = join(folder, `data-${gates}`);
  const settings = settingsFrom({ isolation: { gates } });
  const app = compose({ dataDir, project, others: [another], settings });
  const id = EffectIdSchema.parse(`round-${++rounds}`);
  const request: GateRequest = {
    ref: { stream, id },
    workspace: { stream, path: workspace },
    repository: served.repository,
    gates: [GateSpecSchema.parse({ name: "lint", command: ["node", "-e", "0"] })],
    environment: {},
  };
  try {
    await app.gates.runRound(request);
  } finally {
    await app.store.close();
  }
  return join(dataDir, EVIDENCE_FOLDER, stream, id, "1-lint", "sandbox.json");
}

describe("the gates of an installation", () => {
  it("are held in a sandbox that closes the home of the user who runs boros", async () => {
    const settings = await settingsFileOfAGate("sandboxed");
    const { filesystem } = AskedSchema.parse(JSON.parse(readFileSync(settings, "utf8")));
    expect(filesystem.denyRead).toContain(homedir());
  });

  it("are each opened the repository of their own project to read and not the one of another, and may write neither", async () => {
    for (const [own, other] of [
      [project, another],
      [another, project],
    ] as const) {
      const settings = await settingsFileOfAGate("sandboxed", own);
      const { filesystem } = AskedSchema.parse(JSON.parse(readFileSync(settings, "utf8")));
      expect(filesystem.allowRead).toContain(own.repository);
      expect(filesystem.allowRead).not.toContain(other.repository);
      expect(filesystem.denyWrite).toEqual(expect.arrayContaining([own.repository, other.repository]));
    }
  });

  it("are held in no sandbox when the policy says they run open", async () => {
    expect(existsSync(await settingsFileOfAGate("open"))).toBe(false);
  });
});
