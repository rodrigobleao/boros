import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Finding, FindingSchema } from "@boros/application";
import { partThatFinds } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { EXIT_FAILED, EXIT_OK } from "../../constants.ts";
import { DEFAULT_LISTEN } from "../../service/serve.ts";
import { TEST_POLICY_FILE } from "../../testing/installation.ts";
import { type DoctorAsked, doctor } from "../doctor.ts";

const GIT: Finding = { name: "git", status: "ok", seen: "git 2.50.0 is here." };
const POLICY_THAT_DOES_NOT_READ = "isolation: { gates: ajar }";
const SIGNALS = ["SIGINT", "SIGTERM"] as const;

const OutputSchema = z.strictObject({ canWork: z.boolean(), findings: z.array(FindingSchema) });

let folder: string;
let listenersBefore: ReadonlyMap<NodeJS.Signals, readonly unknown[]>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-doctor-rehearse-"));
  listenersBefore = new Map(SIGNALS.map((signal) => [signal, process.listeners(signal)]));
});

function findAddedListeners() {
  return SIGNALS.flatMap((signal) =>
    process
      .listeners(signal)
      .filter((listener) => !listenersBefore.get(signal)?.includes(listener))
      .map((listener) => ({ signal, listener })),
  );
}

afterEach(() => {
  for (const { signal, listener } of findAddedListeners()) process.removeListener(signal, listener);
  rmSync(folder, { recursive: true, force: true });
});

async function lookWith(policy: string, asked: Pick<DoctorAsked, "rehearse">) {
  const policyFile = join(folder, "policy.yaml");
  writeFileSync(policyFile, policy);
  const projectFile = join(folder, "shop.json");
  const repository = join(folder, "shop.git");
  const gates = [{ name: "check", command: ["true"] }];
  writeFileSync(projectFile, JSON.stringify({ id: "shop", organization: "acme", repository, gates }));

  const said: string[] = [];
  const code = await doctor(
    {
      dataDir: join(folder, "data"),
      projectFiles: [projectFile],
      policyFile,
      json: true,
      listen: DEFAULT_LISTEN,
      ...asked,
    },
    (line) => said.push(line),
    [partThatFinds("git", [GIT])],
  );
  expect(said).toHaveLength(1);
  return { code, ...OutputSchema.parse(JSON.parse(said[0] ?? "")) };
}

describe("a look that is asked to rehearse", () => {
  it("tells what the rehearsal found after everything that the look found, and listens for both signals", async () => {
    const { code, canWork, findings } = await lookWith(POLICY_THAT_DOES_NOT_READ, { rehearse: true });

    expect(findings.map(({ name }) => name)).toEqual([
      "project file",
      "policy file",
      "git",
      "rehearsal of the gates",
    ]);
    expect(findings.at(-1)).toEqual({
      name: "rehearsal of the gates",
      status: "wrong",
      seen: "The policy could not be read, so how the gates would be held is not known and nothing was rehearsed.",
      advice: "Correct the policy file, then ask for the rehearsal again.",
    });
    expect(canWork).toBe(false);
    expect(code).toBe(EXIT_FAILED);
    expect(findAddedListeners().map(({ signal }) => signal)).toEqual(["SIGINT", "SIGTERM"]);
  });
});

describe.each([
  { how: "without the flag", asked: {} },
  { how: "with the flag false", asked: { rehearse: false } },
])("a look $how", ({ asked }) => {
  it("finds the same as ever, makes no data folder and listens for no signal", async () => {
    const { code, canWork, findings } = await lookWith(TEST_POLICY_FILE, asked);

    expect(findings.map(({ name }) => name)).toEqual(["project file", "policy file", "git"]);
    expect(canWork).toBe(true);
    expect(code).toBe(EXIT_OK);
    expect(existsSync(join(folder, "data"))).toBe(false);
    expect(findAddedListeners()).toEqual([]);
  });

  it("tells nothing of a rehearsal when the policy file does not read", async () => {
    const { findings } = await lookWith(POLICY_THAT_DOES_NOT_READ, asked);
    expect(findings.map(({ name }) => name)).toEqual(["project file", "policy file", "git"]);
  });
});
