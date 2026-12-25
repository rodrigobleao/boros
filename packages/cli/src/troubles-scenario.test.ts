import { join } from "node:path";
import { mintToken } from "@boros/api";
import { type Application, type ProjectConfig, ProjectConfigSchema, ServiceSchema } from "@boros/application";
import { credentialProgram, FakeGitHub, reachOnly } from "@boros/issues-github/testing";
import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { statusWithTroubles, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import { serve } from "./serve.ts";
import { installTestProject, type TestInstallation } from "./testing/installation.ts";

const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";

const NOTHING_UNDER_WAY = "0 under way, 0 merged in the last 24 hours";

const ABOUT = "what is asked of the project shop";
const REFUSED = `In the project shop: What is asked of the project could not be read. GitHub answered 401 to GET /repos/${REPOSITORY}/issues?state=open&labels=boros&sort=created&direction=desc&per_page=100&page=1: Bad credentials`;

const ana = mintToken("ana");
const access = { tokens: [ana.entry] };

let installed: TestInstallation;
let github: FakeGitHub;
let project: ProjectConfig;
let secret: string;
let unguard: () => void;

beforeEach(async () => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  installed = await installTestProject();
  github = await FakeGitHub.start();
  secret = github.token;
  const helper = credentialProgram(join(installed.folder, "credentials"), secret);
  const remote = await createRemote(installed.folder, installed.project.repository);
  project = ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url: remote, credentials: helper.program },
    issues: { repository: REPOSITORY, label: "boros", authors: ["ana"] },
  });
  process.env[GITHUB_API_VARIABLE] = github.url;
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  vi.restoreAllMocks();
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

async function workUntilIdle(): Promise<void> {
  const app = compose({ ...installed, project });
  try {
    await work(app, installed.dataDir);
  } finally {
    await app.store.close();
  }
}

function openBorosAgain(readClock: () => number = Date.now): Application {
  const app = compose({ ...installed, project });
  return { ...app, clock: { now: () => InstantSchema.parse(readClock()) } };
}

async function askServiceRoute(app: Application) {
  const serving = await serve(app, installed.dataDir, access, "127.0.0.1:0");
  unguard();
  unguard = reachOnly(github.url, serving.url);
  try {
    const answered = await fetch(`${serving.url}/v1/service`, {
      headers: { authorization: `Bearer ${ana.token}` },
    });
    return ServiceSchema.parse(await answered.json());
  } finally {
    await serving.close();
  }
}

describe("a trouble told while boros works", () => {
  it(
    "is shown by status and by the API, also once boros is opened again, until what it is about works again",
    async () => {
      github.token = "another-secret";
      const before = Date.now();
      await workUntilIdle();
      const after = Date.now();

      const again = openBorosAgain();
      try {
        const lines = await statusWithTroubles(again, project);
        expect(lines.slice(0, 2)).toEqual([NOTHING_UNDER_WAY, "1 open trouble, the oldest first:"]);
        expect(lines[2]).toMatch(
          /^ {2}what is asked of the project shop: In the project shop: .* Bad credentials /,
        );
        expect(lines).toHaveLength(3);
        const [told] = (await askServiceRoute(again)).troubles;
        expect(told).toMatchObject({ about: ABOUT, words: REFUSED });
        expect(told?.firstTold).toBeGreaterThanOrEqual(before);
        expect(told?.firstTold).toBeLessThanOrEqual(after);
        expect(lines[2]).toContain(`(first told ${new Date(told?.firstTold ?? 0).toISOString()}, last told `);
      } finally {
        await again.store.close();
      }

      github.token = secret;
      await workUntilIdle();
      const fixed = openBorosAgain();
      try {
        expect(await statusWithTroubles(fixed, project)).toEqual([NOTHING_UNDER_WAY]);
        expect((await askServiceRoute(fixed)).troubles).toEqual([]);
      } finally {
        await fixed.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "is no longer shown once the days of the policy pass with no new telling of it",
    async () => {
      github.token = "another-secret";
      await workUntilIdle();
      const days = installed.settings.policy.troubles.forgetAfterDays;

      const soon = openBorosAgain(() => Date.now() + (days - 1) * MS_PER_DAY);
      try {
        expect(await statusWithTroubles(soon, project)).toHaveLength(3);
      } finally {
        await soon.store.close();
      }
      const later = openBorosAgain(() => Date.now() + days * MS_PER_DAY);
      try {
        expect(await statusWithTroubles(later, project)).toEqual([NOTHING_UNDER_WAY]);
        expect((await askServiceRoute(later)).troubles).toEqual([]);
      } finally {
        await later.store.close();
      }
    },
    TIMEOUT_MS,
  );
});
