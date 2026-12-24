import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, streamOf } from "@boros/application";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { branchesOf, commitAt, createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import {
  installTestProject,
  requestOf,
  type TestInstallation,
  withoutReplan,
} from "./testing/installation.ts";

const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";
const CHECKED = /^\/repos\/acme\/shop\/commits\/([0-9a-f]{40})\/check-runs/;

const keyOfGitHub = ["gh", "p_", "Q7w".repeat(12)].join("");

let installed: TestInstallation;
let remote: string;
let trunkOfRemote: string;

beforeEach(async () => {
  const fresh = withoutReplan(await installTestProject());
  const policy = PolicySchema.parse({ ...fresh.settings.policy, maxAttemptsPerStep: 1 });
  installed = { ...fresh, settings: { ...fresh.settings, policy } };
  remote = await createRemote(installed.folder, installed.project.repository);
  trunkOfRemote = await commitAt(remote, "main");
});
afterEach(() => installed.remove());

const leaky = requestOf("leaky", {
  title: "Add the settings",
  path: "settings.txt",
  content: `name = shop\ntoken = ${keyOfGitHub}\n`,
});

async function deliver(project: ProjectConfig) {
  const app = compose({ ...installed, project });
  try {
    await submit(app, project, leaky);
    await work(app, installed.dataDir);
    const events = (await streamOf(app, project, StreamIdSchema.parse("leaky")))?.history ?? [];
    return { lines: await overview(app), bodies: events.map((event) => event.body) };
  } finally {
    await app.store.close();
  }
}

async function expectRefusedAsKeys(project: ProjectConfig): Promise<void> {
  const { lines, bodies } = await deliver(project);

  expect(lines).toEqual([expect.stringMatching(/^leaky {2}(parked|failed)/)]);
  expect(bodies).toContainEqual(
    expect.objectContaining({
      type: "GatesFailed",
      gate: "keys",
      detail: expect.stringContaining("settings.txt, line 2: GitHub token"),
    }),
  );
  expect(bodies.map((body) => body.type)).not.toContain("GatesPassed");
  const asked = bodies.filter((body) => body.type === "StreamPlanned");
  const saidSince = bodies.filter((body) => body.type !== "StreamPlanned");
  expect(JSON.stringify(asked)).toContain(keyOfGitHub);
  expect(JSON.stringify(saidSince)).not.toContain(keyOfGitHub);
  expect(await commitAt(remote, "main")).toBe(trunkOfRemote);
  expect(await branchesOf(remote, "boros/*")).toBe("");
}

describe("a step whose work adds a key, with real git and a remote", () => {
  it(
    "is refused before its gates run, and nothing of it enters the trunk of the remote",
    async () => {
      await expectRefusedAsKeys(ProjectConfigSchema.parse({ ...installed.project, remote: { url: remote } }));
    },
    TIMEOUT_MS,
  );

  it(
    "is never offered to the checks at the remote, which are not asked about it",
    async () => {
      const github = await FakeGitHub.start();
      const helper: CredentialProgram = credentialProgram(
        join(installed.folder, "credentials"),
        github.token,
      );
      const judged: string[] = [];
      github.answer = (call) => {
        const [, commit] = CHECKED.exec(call.path) ?? [];
        if (commit === undefined) return undefined;
        judged.push(commit);
        const run = { id: judged.length, name: "verify", status: "completed", conclusion: "success" };
        return { status: 200, body: { check_runs: [run] } };
      };
      process.env[GITHUB_API_VARIABLE] = github.url;
      const unguard = reachOnly(github.url);
      try {
        await expectRefusedAsKeys(
          ProjectConfigSchema.parse({
            ...installed.project,
            remote: { url: remote, credentials: helper.program },
            checks: { repository: REPOSITORY },
          }),
        );
        expect(judged).toEqual([]);
      } finally {
        unguard();
        delete process.env[GITHUB_API_VARIABLE];
        await github.close();
      }
    },
    TIMEOUT_MS,
  );
});
