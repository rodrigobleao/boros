import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { PolicySchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { createRepository } from "@boros/workspace-git/testing";
import { type Request, RequestSchema } from "../commands.ts";
import { DATABASE_FILE } from "../constants.ts";
import { makeDataFolder } from "../folders.ts";
import { type Settings, settingsFrom } from "../settings.ts";

/**
 * The policy of the tests, as it is written in a file. The work is done by the runtime that follows
 * scripts, and the gates run open: what they run is written by the test, and a sandbox per gate
 * would only make every test slower. The sandbox has tests of its own. An effect that fails is
 * tried again at once: these tests run on the clock of the machine, and must not wait for it. The
 * disk has no floor: they use the disk of the machine, and must not depend on how full it is.
 */
export const TEST_POLICY_FILE =
  "routes:\n  implement:\n    runtime: scripted\nisolation:\n  gates: open\neffectTries:\n  firstPauseSeconds: 0\ndisk:\n  floorGigabytes: 0\n";

export const PLACES_LINE_UNDER_TEST_POLICY =
  "places: 2 of 2 open. The policy sets no limit on the load or the free memory of the machine, so the highest number is open.";

/**
 * The settings that a policy file of a scenario gives, with no floor on the disk unless it names
 * one: a scenario uses the disk of the machine, and must not depend on how full it is. A scenario
 * that builds its own settings builds them here, and not with `settingsFrom`, whose floor is the
 * default of the policy.
 */
export function scenarioSettings(written: Readonly<Record<string, unknown>>): Settings {
  return settingsFrom({ disk: { floorGigabytes: 0 }, ...written });
}

const TEST_SETTINGS = scenarioSettings({
  routes: { implement: { runtime: "scripted" } },
  isolation: { gates: "open" },
  effectTries: { firstPauseSeconds: 0 },
});

/**
 * The gate of the test project. It fails while any text file at the top says BROKEN, and also when
 * left.txt and right.txt are both there: two changes that pass alone and break together.
 */
const CHECK_SCRIPT = `import { existsSync, readdirSync, readFileSync } from "node:fs";
const texts = readdirSync(".").filter((name) => name.endsWith(".txt"));
const broken = texts.some((name) => readFileSync(name, "utf8").includes("BROKEN"));
const clash = existsSync("left.txt") && existsSync("right.txt");
process.exit(broken || clash ? 1 : 0);
`;

/**
 * The same installation under a policy that plans nothing again: a stream whose step nothing
 * finished is parked there, as the tests of a parked stream want it.
 */
export function withoutReplan(installed: TestInstallation): TestInstallation {
  const policy = PolicySchema.parse({ ...installed.settings.policy, replan: { times: 0 } });
  return { ...installed, settings: { ...installed.settings, policy } };
}

export type TestInstallation = {
  readonly folder: string;
  readonly dataDir: string;
  readonly project: ProjectConfig;
  readonly settings: Settings;
  remove(): void;
};

/** A project with one commit and one gate, in a folder of its own, and an empty data folder. */
export async function installTestProject(): Promise<TestInstallation> {
  const folder = mkdtempSync(join(tmpdir(), "boros-scenario-"));
  const repository = await createRepository(folder, {
    "README.md": "A shop.\n",
    "prices.txt": "10\n",
    "check.mjs": CHECK_SCRIPT,
  });
  const project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    gates: [{ name: "check", command: ["node", "check.mjs"] }],
  });
  return {
    folder,
    dataDir: join(folder, "data"),
    project,
    settings: TEST_SETTINGS,
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

/**
 * Starts the installation in its data folder, as a first submit would: a database that holds
 * nothing yet. A command that only reads or steers refuses a folder without one.
 */
export function startInstallation(installed: TestInstallation): void {
  makeDataFolder(installed.dataDir);
  new SqliteStore(join(installed.dataDir, DATABASE_FILE)).close();
}

type FileToWrite = {
  readonly title: string;
  readonly path: string;
  readonly content: string;
  readonly waitMs?: number;
};

/** A request whose steps each write one file, optionally after a pause. */
export function requestOf(stream: string, ...files: FileToWrite[]): Request {
  return RequestSchema.parse({
    stream,
    intent: "Sell books in the shop.",
    steps: files.map(({ title, path, content, waitMs }) => ({
      title,
      script: {
        actions: [
          ...(waitMs === undefined ? [] : [{ kind: "wait", ms: waitMs }]),
          { kind: "write", path, content },
        ],
      },
    })),
  });
}
