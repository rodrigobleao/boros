import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CardDetails, ChatMessage, SessionInfo } from "@boros/shared";
import { vi } from "vitest";
import { z } from "zod";
import { Passkeys } from "../../src/auth/passkeys";
import { Db } from "../../src/db/database";
import { Heart } from "../../src/heart";
import { type BorosPaths, borosPaths } from "../../src/paths";
import { createApp } from "../../src/server/app";
import { SettingsStore, settingsPaths } from "../../src/settings/store";
import { tempDir } from "../temp";
import type { Agents } from "./agents";
import { FakeGitHubBackend, FakeRepos } from "./fake-github";

const repo = join(import.meta.dirname, "../../../..");

/** What outlives a heart: the folders, the database file in them and GitHub. */
export interface World {
  paths: BorosPaths;
  repos: FakeRepos;
  backend: FakeGitHubBackend;
}

/**
 * A machine of its own: temporary folders and git configuration, with no network. Git may only use local
 * transports and `fetch` refuses, so a step that reaches for GitHub or a model fails. The caller undoes the
 * environment and global stubs after each test.
 */
export function createWorld(): World {
  const root = tempDir("e2e-world");
  const gitconfig = join(root, "gitconfig");
  writeFileSync(gitconfig, "[user]\n\tname = e2e\n\temail = e2e@localhost\n[init]\n\tdefaultBranch = main\n");
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitconfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
  vi.stubGlobal("fetch", async (input: unknown) => {
    throw new Error(`the e2e suite has no network: ${String(input)}`);
  });
  const paths = borosPaths({
    BOROS_HOME: join(root, "home"),
    BOROS_DEV_ROOT: join(root, "Dev"),
    BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
    BOROS_REPO_DIR: repo,
    BOROS_PREY_DIR: join(import.meta.dirname, "../fixtures/prey"),
  });
  mkdirSync(paths.home, { recursive: true });
  mkdirSync(paths.settingsRepo, { recursive: true });
  const fake = [{ runtime: "fake", tier: "standard" }];
  new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).update({
    runtimes: { fake: { enabled: true } },
    roles: { head: fake, fang: fake, chew: fake, planning: fake, judge: fake },
    projects: { root: join(root, "Dev") },
    // Only `eat` may start a card.
    alwaysFeasting: { enabled: false },
    // A card paused for quota tries again after about a second.
    feast: { quotaRetryMinutes: 0.02 },
  });
  const repos = new FakeRepos(join(root, "github"));
  return { paths, repos, backend: new FakeGitHubBackend(repos) };
}

const PendingActions = z.object({
  pendingActions: z.array(z.object({ id: z.string(), summary: z.string() })),
});

/** One running boros: a heart and its HTTP app on the world's database and folders. */
export function startBoros(world: World, agents: Agents) {
  const { paths } = world;
  const db = new Db(paths.db);
  const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
  const client = world.repos.client();
  const heart = new Heart({
    paths,
    db,
    settings,
    backend: world.backend,
    github: async () => client,
    adapters: { fake: agents },
    signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
    quotaMarginMs: 0,
    checksPollMs: 1,
    // Never restart or update the test process, and never touch the runtime's real temporary folders.
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    agentTempDirs: [],
  });
  heart.start(100);
  const { app } = createApp({
    heart,
    settings,
    passkeys: new Passkeys(db),
    uiDist: join(paths.home, "no-ui"),
    settingsRepo: paths.settingsRepo,
    authDisabled: true,
  });

  // Requests go through the app's own routes in process: no port, so it also runs inside an agent's sandbox.
  async function call<T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T> {
    const response = await app.request(
      path,
      body === undefined
        ? undefined
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    const text = await response.text();
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${text}`);
    return schema.parse(JSON.parse(text));
  }

  return {
    head: (project: string | null) => call(SessionInfo, "/api/head", { project }),
    say: async (sessionId: string, text: string) => {
      await call(z.object({ ok: z.literal(true) }), "/api/chat", { sessionId, text });
    },
    messages: (sessionId: string) => call(z.array(ChatMessage), `/api/sessions/${sessionId}/messages`),
    pendingActions: async () => (await call(PendingActions, "/api/state")).pendingActions,
    approve: async (id: string) => {
      await call(z.object({ ok: z.literal(true) }), `/api/actions/${id}/approve`, {});
    },
    command: async (project: string, command: string) =>
      (await call(z.object({ reply: z.string() }), "/api/command", { project, command })).reply,
    card: (project: string, id: string) => call(CardDetails, `/api/cards/${project}/${id}`),
    /** What a process exit does: the timers stop and the database closes. Nothing in flight is wound down. */
    stop: () => {
      heart.stop();
      db.close();
    },
  };
}

export type Boros = ReturnType<typeof startBoros>;
