import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Heart } from "../heart";
import { SupervisedSessions } from "../runtimes/supervised";
import { hosted } from "../runtimes/supervisor-process";
import { type AgentEvent, type AgentSession, Channel, type RuntimeAdapter } from "../runtimes/types";
import { deployGuard } from "../update/deploy-guard";
import { moveLogPath } from "../update/move-log";
import { type LaunchdService, relaunchDetached } from "../update/service";

afterEach(stopHeart);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A fake runtime whose turns end when the test says so, so a turn outlives the move. */
class GatedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  sessions: Array<{ level: string; received: string[]; events: Channel<AgentEvent> }> = [];

  async status() {
    return { installed: true, version: "gated", detail: "test double" };
  }

  start(opts: Parameters<RuntimeAdapter["start"]>[0]): AgentSession {
    const session = { level: opts.level, received: [] as string[], events: new Channel<AgentEvent>() };
    this.sessions.push(session);
    session.events.push({ type: "session", runtimeSessionId: `gated-${this.sessions.length}` });
    return {
      events: session.events,
      send: (text) => session.received.push(text),
      interrupt: async () => {},
      close: () => session.events.close(),
    };
  }

  fang() {
    return this.sessions.find((s) => s.level === "executor");
  }

  finish(text: string): void {
    const events = this.fang()?.events;
    events?.push({ type: "text", text });
    events?.push({
      type: "result",
      isError: false,
      text,
      costUsd: 0.01,
      durationMs: 5,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    });
  }
}

/**
 * The development checkout on main, whose supervisor protocol is `protocol`; no release is tagged yet. Main is ahead
 * of the commit the first release will tag by a dependency change, as it usually is.
 */
function checkout(protocol: { oldest: number; newest: number }) {
  const dev = join(tempDir("move"), "Dev/boros");
  mkdirSync(join(dev, "apps/supervisor/src"), { recursive: true });
  writeFileSync(
    join(dev, "apps/supervisor/src/protocol.ts"),
    `export const PROTOCOL_VERSION = ${protocol.newest};\nexport const OLDEST_PROTOCOL = ${protocol.oldest};\n`,
  );
  git(dev, "init", "-q", "-b", "main");
  git(dev, "config", "user.name", "t");
  git(dev, "config", "user.email", "t@t");
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "supervisor");
  writeFileSync(join(dev, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "dependencies");
  return dev;
}

/** launchd with the agent loaded, and the agent's plist starting the heart from `repo`. */
function launchd(repo: string): { service: LaunchdService; launchctl: string } {
  const dir = tempDir("launchd");
  const plist = join(dir, "dev.boros.heart.plist");
  writeFileSync(plist, `<plist><dict><key>WorkingDirectory</key><string>${repo}</string></dict></plist>`);
  writeFileSync(join(dir, "loaded"), "");
  const launchctl = join(dir, "launchctl");
  writeFileSync(
    launchctl,
    `#!/bin/sh
case "$1" in
  print) [ -f '${dir}/loaded' ] ;;
  bootout) rm -f '${dir}/loaded' ;;
  bootstrap) touch '${dir}/loaded' ;;
esac
`,
  );
  chmodSync(launchctl, 0o755);
  return { service: { label: "dev.boros.heart", plist, domain: "gui/501" }, launchctl };
}

/** A heart on main under the session supervisor, with APP-1's fang at work and then the first release tagged. */
async function movingHeart(protocol: { oldest: number; newest: number }) {
  const runtime = new GatedRuntime();
  let shutdown = false;
  const host = new SupervisorHost({
    runtimes: { fake: hosted(runtime) },
    version: "test",
    onShutdown: () => {
      shutdown = true;
    },
  });
  const connect = () =>
    new SupervisedSessions(async () => {
      const { host: end, client } = memoryLink();
      host.connect(end);
      return new SupervisorClient(client);
    });
  const dev = checkout(protocol);
  const agent = launchd(dev);
  const steps: string[] = [];
  const ok = async () => ({ ok: true, output: "" });
  let home = "";
  const t = setup({}, undefined, {
    supervisor: connect(),
    repoDir: dev,
    update: {
      restart: () => steps.push("restart"),
      checkEveryMs: 0,
      install: ok,
      smoke: ok,
      build: ok,
      service: agent.service,
      relaunch: (service) =>
        relaunchDetached(service, {
          log: moveLogPath(home),
          launchctl: agent.launchctl,
          delaySeconds: 0,
        }),
    },
  });
  home = t.paths.home;
  mkdirSync(home, { recursive: true });
  t.heart.start(3_600_000);
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
  );
  await t.heart.command("app", "bite", "APP-1");
  await until(() => (runtime.fang()?.received.length ?? 0) > 0);
  git(dev, "tag", "v0.1.0", "HEAD~1");
  const notes = () =>
    t.db
      .all<{ body: string }>("SELECT body FROM notifications WHERE title = 'boros moves to its releases'")
      .map((n) => n.body);
  return { t, runtime, host, connect, agent, steps, notes, project, shutDown: () => shutdown };
}

describe("the move from main to the release checkout (FIX-135)", { timeout: 60_000 }, () => {
  it("keeps a running card's session for the heart of the release, and logs each step with its time", async () => {
    const m = await movingHeart({ oldest: 1, newest: 1 });
    const { t } = m;

    expect(await t.heart.updater.maybeUpdate()).toBe("restarting");
    expect(m.shutDown()).toBe(false);
    expect(m.notes().join()).toContain("Running agent sessions keep running.");
    // The bootout stops this heart: it never exits by itself, which would let launchd start the old one again.
    expect(m.steps).toEqual([]);
    expect(await t.heart.updater.maybeUpdate()).toBe("idle");
    const log = () => readFileSync(moveLogPath(t.paths.home), "utf8");
    await until(() => existsSync(moveLogPath(t.paths.home)) && log().includes("bootstrap done"));

    // launchd starts the heart of the release: the guard runs first, then the heart attaches.
    t.heart.stop();
    t.heart.sessions.detach();
    expect(deployGuard(t.paths.home, t.paths.release, () => {})).toBe(false);
    const next = new Heart({
      paths: { ...t.paths, repo: t.paths.release },
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
      supervisor: m.connect(),
    });
    replaceHeart(next);
    await next.recover();

    const status = async () => (await t.backend.listCards(m.project)).find((c) => c.id === "APP-1")?.status;
    expect(await status()).toBe("in_progress");
    expect(m.host.list()).toHaveLength(1);
    expect(m.runtime.sessions).toHaveLength(1);
    const fang = t.db.get<{ id: string; state: string }>(
      "SELECT id, state FROM sessions WHERE kind = 'fang'",
    );
    expect(fang?.state).not.toBe("ended");
    m.runtime.finish("finished my turn on the release");
    await next.idle();
    expect(chatSays(next, fang?.id ?? "", "finished my turn on the release")).toBe(true);

    const lines = log().trim().split("\n");
    for (const line of lines) expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z /);
    const at = (step: string) => lines.findIndex((l) => l.includes(step));
    const order = [
      "plist switched",
      "bootout of dev.boros.heart",
      "bootout done",
      "bootstrap done",
      "first boot after the move to v0.1.0",
    ].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("restarts the sessions only when the release's heart cannot speak to the supervisor, and says why", async () => {
    const m = await movingHeart({ oldest: 2, newest: 3 });
    // The running card is checkpointed at once instead of holding the move.
    m.t.settings.update({ scheduler: { updateDrainMinutes: 0 } });

    expect(await m.t.heart.updater.maybeUpdate()).toBe("restarting");
    expect(m.shutDown()).toBe(true);
    expect(m.notes().join()).toContain(
      "Running agent sessions are restarted: the running session supervisor speaks protocol 1, and the heart of v0.1.0 speaks 2 to 3.",
    );
    await until(() => readFileSync(moveLogPath(m.t.paths.home), "utf8").includes("bootstrap done"));
  });
});
