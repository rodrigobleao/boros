/**
 * A heart in a process of its own, so that a test can SIGKILL it. It runs on the world's folders and database, with
 * the fake agents and a GitHub kept on disk; the parent reaches its app over the process channel (no port).
 */
import { join } from "node:path";
import { Passkeys } from "../../src/auth/passkeys";
import { Db } from "../../src/db/database";
import { Heart } from "../../src/heart";
import { createApp } from "../../src/server/app";
import { SettingsStore, settingsPaths } from "../../src/settings/store";
import { Agents } from "../e2e/agents";
import { FakeRepos, PersistedGitHubBackend } from "../e2e/fake-github";
import { Answer, Ask, type ProcessConfig } from "./protocol";

const send = (answer: Answer): void => {
  process.send?.(Answer.parse(answer));
};

globalThis.fetch = async (input) => {
  throw new Error(`the crash suite has no network: ${String(input)}`);
};
// The test process went away: never outlive it.
process.on("disconnect", () => process.exit(1));

// Written by the parent test, which is the only caller.
const config = JSON.parse(process.argv[2] ?? "") as ProcessConfig;
const { paths } = config;
const db = new Db(paths.db);
const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
const repos = new FakeRepos(config.repos);
const client = repos.client();
const agents = new Agents(config.agents);
const heart = new Heart({
  paths,
  db,
  settings,
  backend: new PersistedGitHubBackend(repos, config.github, config.hold),
  github: async () => client,
  adapters: { fake: agents },
  signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
  quotaMarginMs: 0,
  checksPollMs: 25,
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

process.on("message", (message) => {
  const ask = Ask.parse(message);
  if (ask.kind === "agents") {
    const { held, refused, fangs, headInputs } = agents;
    send({ kind: "agents", id: ask.id, agents: { held, refused, fangs, headInputs } });
    return;
  }
  const init =
    ask.body === undefined
      ? undefined
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ask.body) };
  void Promise.resolve(app.request(ask.path, init))
    .then(async (response) =>
      send({ kind: "response", id: ask.id, status: response.status, text: await response.text() }),
    )
    .catch((e: unknown) => send({ kind: "response", id: ask.id, status: 500, text: String(e) }));
});
send({ kind: "ready" });
