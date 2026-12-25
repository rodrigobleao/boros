import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, GateSpecSchema, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { compose } from "./compose.ts";
import { EVIDENCE_FOLDER } from "./constants.ts";
import { settingsFrom } from "./settings.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-held-gates-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const workspace = join(folder, "workspace");
mkdirSync(workspace);
const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository: "/nowhere.git" });
const stream = StreamIdSchema.parse("stream-1");
const AskedSchema = z.object({ filesystem: z.object({ denyRead: z.array(z.string()) }) });

let rounds = 0;
async function settingsFileOfAGate(gates: "sandboxed" | "open"): Promise<string> {
  const dataDir = join(folder, `data-${gates}`);
  const app = compose({ dataDir, project, settings: settingsFrom({ isolation: { gates } }) });
  const id = EffectIdSchema.parse(`round-${++rounds}`);
  const request: GateRequest = {
    ref: { stream, id },
    workspace: { stream, path: workspace },
    gates: [GateSpecSchema.parse({ name: "lint", command: ["node", "-e", "0"] })],
    environment: {},
  };
  try {
    await app.gates.run(request);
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

  it("are held in no sandbox when the policy says they run open", async () => {
    expect(existsSync(await settingsFileOfAGate("open"))).toBe(false);
  });
});
