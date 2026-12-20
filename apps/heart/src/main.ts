import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeId } from "@boros/shared";
import { serve } from "@hono/node-server";
import { execa } from "execa";
import pino from "pino";
import { Passkeys } from "./auth/passkeys";
import { bootGuard } from "./boot";
import { refreshHeartPlist } from "./cli/install";
import { probeInternet } from "./connectivity/connectivity";
import { GitHubBackend, MemoryBackend } from "./core/backend";
import { Db } from "./db/database";
import { GitHub, sharedGitHub } from "./github/github";
import { DbOutbox } from "./github/outbox";
import { Heart } from "./heart";
import { InvalidIssues } from "./heart/invalid-issues";
import { borosPaths } from "./paths";
import { Replicator, replicaDir, restoreState } from "./replica/replica";
import { AcpAdapter } from "./runtimes/acp";
import { ClaudeAdapter } from "./runtimes/claude";
import { CodexAdapter } from "./runtimes/codex";
import { FakeAdapter } from "./runtimes/fake";
import { SupervisedSessions } from "./runtimes/supervised";
import { ensureSupervisor } from "./runtimes/supervisor-process";
import type { RuntimeAdapter, RuntimeStatus } from "./runtimes/types";
import { systemPower } from "./scheduler/power";
import { MacKeychain, MemoryKeyStore } from "./secrets/keys";
import { KeyProxy } from "./secrets/proxy";
import { createApp } from "./server/app";
import { ensureCliToken } from "./server/cli-token";
import { SettingsStore, settingsPaths } from "./settings/store";
import { SettingsAutoCommit } from "./settings/sync";
import { deployGuard } from "./update/deploy-guard";
import { heartService } from "./update/heart-service";
import { logMove } from "./update/move-log";
import { deployRecord } from "./update/updater";
import { notifyMac } from "./volume/notify";

export function isolationResults(home: string): Partial<Record<RuntimeId, boolean>> {
  const file = join(home, "isolation.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

/** How long a runtime's status (installed, version) is trusted before Settings asks the runtime again. */
const STATUS_TTL_MS = 60_000;

/** The installed runtimes, asked of each adapter at most once a minute: each asks its command for its version. */
export function cachedStatus(
  adapters: Record<RuntimeId, RuntimeAdapter>,
  now: () => number = Date.now,
): () => Promise<Partial<Record<RuntimeId, RuntimeStatus>>> {
  let cached: { at: number; value: Partial<Record<RuntimeId, RuntimeStatus>> } | null = null;
  return async () => {
    if (cached && now() - cached.at < STATUS_TTL_MS) return cached.value;
    const entries = await Promise.all(
      (Object.keys(adapters) as RuntimeId[]).map(async (id): Promise<[RuntimeId, RuntimeStatus]> => {
        try {
          return [id, await adapters[id].status()];
        } catch (e) {
          return [id, { installed: false, version: null, detail: `status failed: ${String(e)}` }];
        }
      }),
    );
    cached = { at: now(), value: Object.fromEntries(entries) };
    return cached.value;
  };
}

export async function startHeart(opts: { demo?: boolean } = {}) {
  const paths = borosPaths();
  const log = pino({ name: "heart" });
  // Only ever start on its own state: never create an empty state folder where an unmounted volume should be.
  if (!opts.demo) {
    const guard = bootGuard(paths.home, {
      expectedId: process.env.BOROS_HOME_ID,
      log: { info: (m) => log.info(m), error: (m) => log.error(m) },
      notify: (title, body) => {
        const e = notifyMac(title, body);
        if (e) log.error(`could not show the macOS notification: ${e.message}`);
      },
    });
    if (!guard.ok) process.exit(1);
  }
  // After a self-update that keeps failing at boot, go back to the previous version before anything else.
  if (!opts.demo && deployGuard(paths.home, paths.repo, (m) => log.error(m))) process.exit(1);
  const sync = new SettingsAutoCommit(paths.settingsRepo, log);
  const settings = new SettingsStore({
    ...settingsPaths(paths.settingsRepo, paths.brain),
    onChange: () => sync.schedule(),
  });
  // A lost state.db comes back from its replica on another disk before anything opens it (ADR 0047).
  const stateSettings = settings.get().state;
  const replica = replicaDir(stateSettings.replicaDir);
  const replicaLog = { info: (m: string) => log.info(m), error: (m: string) => log.error(m) };
  restoreState(paths.db, replica, replicaLog);
  const db = new Db(paths.db);
  const replicator = new Replicator(db, paths.db, {
    dir: replica,
    intervalSeconds: stateSettings.replicaSeconds,
    snapshotDays: stateSettings.snapshotDays,
    log: replicaLog,
  });
  replicator.start();
  const isolation = isolationResults(paths.home);
  // Executing roles need a passed isolation test (Codex and ACP agents: `boros doctor --isolation`); Claude's SDK
  // sandbox fails closed (failIfUnavailable). The sessions and the AI page use the same predicate.
  const isolated = (r: RuntimeId) => r === "claude" || r === "fake" || isolation[r] === true;
  const adapters: Record<RuntimeId, RuntimeAdapter> = {
    // A refusal's reset clock time is read with the grace the settings give, when the refusal comes (FIX-253).
    claude: new ClaudeAdapter(paths.mounts, () => settings.get().feast.quotaResetGraceMinutes),
    codex: new CodexAdapter(),
    fake: new FakeAdapter(),
    acp: new AcpAdapter({ config: () => settings.get().runtimes.acp }),
  };
  // API keys stay in the Keychain: runtimes reach their provider through this loopback proxy (HEART-57). Without it,
  // sessions on apiKey AIs fail for availability and routing moves on.
  const apiKeys = new KeyProxy({ keys: opts.demo ? new MemoryKeyStore() : new MacKeychain() });
  try {
    await apiKeys.listen();
  } catch (e) {
    log.error(`the API key proxy did not start: ${e instanceof Error ? e.message : String(e)}`);
  }
  // The backend is built before the heart it reports to (ADR 0037).
  let heartRef: Heart | null = null;
  // One GitHub client for the whole heart (ADR 0067): its queue's limits follow the settings, and comments go through
  // the outbox, whose entries a killed heart left are sent once GitHub is first reached. Built once even when the
  // backend and the heart ask at the same time: two clients would mean two queues and two replays.
  const github = sharedGitHub(async () => {
    const gh = await GitHub.fromGhCli({ limits: () => settings.get().github, outbox: new DbOutbox(db) });
    void gh.replayOutbox().then(
      (r) => {
        if (r.sent + r.found + r.dropped > 0 || r.failed.length > 0)
          log.info(
            `GitHub outbox replayed: ${r.sent} sent, ${r.found} already on GitHub, ${r.dropped} dropped${r.failed.length > 0 ? `; kept for the next start: ${r.failed.join("; ")}` : ""}`,
          );
      },
      (e: unknown) => log.error(`GitHub outbox replay failed: ${e instanceof Error ? e.message : String(e)}`),
    );
    return gh;
  });

  // Agent sessions run in the session supervisor, so this process can restart at any time (ADR 0058). The demo
  // keeps them in process.
  const supervisor = opts.demo
    ? undefined
    : new SupervisedSessions(() =>
        ensureSupervisor({ home: paths.home, logs: paths.logs, log: (m) => log.info(m) }),
      );
  const invalidIssues = new InvalidIssues({
    kvGet: (k) => db.kvGet(k),
    kvSet: (k, v) => db.kvSet(k, v),
    comment: async (repo, number, body) => (await github()).comment(repo, number, body),
    problem: (title, body) => {
      if (!heartRef?.connectivity.isOffline()) heartRef?.notify("heart.problem", title, body);
    },
  });
  const heart = new Heart({
    log,
    supervisor,
    // The machine's real power source (boros#1555): only the daemon reads it; a heart without this port watches none.
    power: systemPower(),
    paths,
    db,
    settings,
    backend: opts.demo
      ? new MemoryBackend()
      : new GitHubBackend(
          github,
          {
            // Offline, GitHub failing is the outage itself: it has its own notification (FIX-77).
            problem: (title, body) => {
              if (!heartRef?.connectivity.isOffline()) heartRef?.notify("heart.problem", title, body);
            },
            invalid: (issue) => invalidIssues.report(issue),
            migrated: (project, summary) =>
              heartRef?.digest.recordNote(project, {
                ref: "github-native-fields",
                title: "Cards moved to GitHub native fields",
                detail: summary,
              }),
          },
          // Cards are read as repo#N with their old id as alias; every consumer resolves aliases (HEART-140, FIX-210).
          { issueIds: true },
        ),
    github: opts.demo ? undefined : github,
    adapters,
    isolated,
    apiKeys,
    // A lost connection holds the cards and resumes them by itself (FIX-77); the demo never goes offline.
    connectivity: opts.demo ? undefined : { probe: () => probeInternet() },
  });
  heartRef = heart;
  heart.start();
  // An older install's agent gets the settings added since it was installed.
  const service = opts.demo ? null : heartService();
  if (service)
    try {
      refreshHeartPlist({
        plist: service.plist,
        notify: (title, body) => heart.notify("card.handoff", title, body),
      });
    } catch (e) {
      heart.problem(e, "launchd agent");
    }
  if (!opts.demo)
    heart.afterBoot(async () => {
      const r = await execa("pnpm", ["boros", "doctor"], { cwd: paths.repo, reject: false, all: true });
      return { ok: r.exitCode === 0, output: r.all ?? "" };
    });

  const passkeys = new Passkeys(db);
  const { app, injectWebSocket } = createApp({
    heart,
    settings,
    passkeys,
    uiDist: paths.uiDist,
    settingsRepo: paths.settingsRepo,
    authDisabled: process.env.BOROS_AUTH === "off",
    cliToken: ensureCliToken(paths.cliToken),
    runtimeStatus: cachedStatus(adapters),
    isolated,
    setup: async () => {
      const gh = await execa("gh", ["auth", "status"], { reject: false });
      const claude = await new ClaudeAdapter(paths.mounts).status();
      const isolated = isolationResults(paths.home);
      return [
        {
          id: "github",
          label: "GitHub CLI logged in",
          done: gh.exitCode === 0,
          fix: "On the Mac: gh auth login, then gh auth refresh -s project",
        },
        {
          id: "claude",
          label: "Claude Code installed and logged in",
          done: claude.installed,
          fix: claude.detail,
        },
        {
          id: "isolation",
          label: "Sandbox proven for Claude",
          done: isolated.claude === true,
          fix: "On the Mac: boros doctor --isolation",
        },
        {
          id: "project",
          label: "First project",
          done: heart.projects.list().some((p) => p.slug !== "boros"),
          fix: "Say hatch (new project) or coil (existing repository) in this chat",
        },
      ];
    },
  });
  const port = settings.get().web.port;
  const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
    log.info(`boros heart on http://127.0.0.1:${port} (brain ${heart.brainVersion()})`);
    // The last step of a move to the release checkout: the heart answers again.
    if (!opts.demo && deployRecord(paths.home)?.channel === "migration")
      logMove(paths.home, `the heart serves on port ${port} from ${paths.repo}`);
    if (!passkeys.hasDevices())
      log.info(`No device paired yet. Pairing code: ${passkeys.newPairingCode()} (valid 10 minutes)`);
  });
  injectWebSocket(server);
  let stopping = false;
  const shutdown = async (signal: "SIGTERM" | "SIGINT") => {
    if (stopping) return;
    stopping = true;
    // Every running card's work is committed on its branch and its checkpoint stored first: after the restart it
    // resumes its session in the same worktree (HEART-118).
    await heart
      .checkpointForExit(signal)
      .catch((e: unknown) =>
        log.error(`checkpoint before ${signal} failed: ${e instanceof Error ? e.message : String(e)}`),
      );
    heart.stop();
    // The sessions keep running in the supervisor for the next heart.
    heart.sessions.detach();
    void supervisor?.disconnect();
    apiKeys.close();
    server.close();
    await replicator.stop();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  return heart;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void startHeart({ demo: process.argv.includes("--demo") });
}
