import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { CommandResult } from "./install";
import {
  formatWatchdogStatus,
  installWatchdog,
  parseWatchdogStatus,
  readWatchdogStatus,
  requestWatchdogRestart,
  requestWatchdogRollback,
  WATCHDOG_BUNDLER,
  WATCHDOG_LABEL,
  watchdogDir,
} from "./watchdog";

const flat = (s: string) => s.replace(/\s+/g, "");

function setup(bundle?: (out: string) => Promise<void>) {
  const root = tempDir("watchdog");
  const home = join(root, "data");
  const userHome = join(root, "user");
  const commands: string[][] = [];
  const deps = {
    paths: { home, cliToken: join(home, "cli-token"), vapid: join(home, "vapid.json") },
    port: 7414,
    uid: 501,
    userHome,
    nodePath: process.execPath,
    bundle:
      bundle ??
      (async (out: string) => {
        writeFileSync(out, "// bundled\n");
      }),
    run: async (cmd: string, args: string[]): Promise<CommandResult> => {
      commands.push([cmd, ...args]);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  return { root, home, userHome, commands, deps };
}

describe("installWatchdog", () => {
  it("installs a launchd agent dev.boros.watchdog that starts the copy under the data folder at load and keeps it alive", async () => {
    const t = setup();
    expect(await installWatchdog(t.deps)).toMatchObject({ ok: true });
    const plist = readFileSync(join(t.userHome, "Library/LaunchAgents/dev.boros.watchdog.plist"), "utf8");
    const dir = watchdogDir(t.home);
    expect(flat(plist)).toContain(`<key>Label</key><string>${WATCHDOG_LABEL}</string>`);
    expect(flat(plist)).toContain("<key>RunAtLoad</key><true/>");
    expect(flat(plist)).toContain("<key>KeepAlive</key><true/>");
    expect(flat(plist)).toContain(
      `<array><string>${process.execPath}</string><string>${join(dir, "watchdog.cjs")}</string><string>${join(dir, "config.json")}</string></array>`,
    );
    expect(existsSync(join(dir, "watchdog.cjs"))).toBe(true);
    expect(t.commands.at(-1)).toEqual([
      "launchctl",
      "bootstrap",
      "gui/501",
      join(t.userHome, "Library/LaunchAgents/dev.boros.watchdog.plist"),
    ]);
  });

  it("points the watchdog at the heart's health endpoint, token, VAPID keys and subscriptions snapshot", async () => {
    const t = setup();
    await installWatchdog(t.deps);
    const config = JSON.parse(readFileSync(join(watchdogDir(t.home), "config.json"), "utf8"));
    expect(config).toEqual({
      healthUrl: "http://127.0.0.1:7414/api/health",
      tokenFile: join(t.home, "cli-token"),
      heartService: "gui/501/dev.boros.heart",
      vapidFile: join(t.home, "vapid.json"),
      subscriptionsFile: join(t.home, "push-subscriptions.json"),
      waitStatusFile: join(t.userHome, "Library/Application Support/boros/volume-wait.json"),
      stateDir: watchdogDir(t.home),
      logFile: join(t.userHome, "Library/Logs/boros/watchdog.log"),
    });
  });

  it("keeps the working copy when the new bundle does not run on its own", async () => {
    const t = setup();
    mkdirSync(watchdogDir(t.home), { recursive: true });
    writeFileSync(join(watchdogDir(t.home), "watchdog.cjs"), "// working copy\n");
    t.deps.run = async (cmd) =>
      cmd === process.execPath
        ? { exitCode: 1, stdout: "", stderr: "Cannot find module 'web-push'" }
        : { exitCode: 0, stdout: "", stderr: "" };
    expect(await installWatchdog(t.deps)).toEqual({
      ok: false,
      text: "the bundled watchdog does not run on its own: Cannot find module 'web-push'",
    });
    expect(readFileSync(join(watchdogDir(t.home), "watchdog.cjs"), "utf8")).toBe("// working copy\n");
    expect(existsSync(join(watchdogDir(t.home), "watchdog.cjs.new"))).toBe(false);
  });

  it("installs a copy that runs without the boros checkout", async () => {
    const t = setup(async (out) => {
      execFileSync(process.execPath, [WATCHDOG_BUNDLER, out]);
    });
    t.deps.run = async (cmd, args) => {
      if (cmd !== process.execPath) return { exitCode: 0, stdout: "", stderr: "" };
      try {
        return { exitCode: 0, stdout: execFileSync(cmd, args, { encoding: "utf8" }), stderr: "" };
      } catch (e) {
        return { exitCode: 1, stdout: "", stderr: String(e) };
      }
    };
    expect(await installWatchdog(t.deps)).toMatchObject({ ok: true });
    // The copy lives outside the repository: no node_modules to resolve from, as with a broken or missing checkout.
    const out = execFileSync(process.execPath, [join(watchdogDir(t.home), "watchdog.cjs"), "--check"], {
      cwd: t.root,
      encoding: "utf8",
    });
    expect(out).toBe("watchdog ok\n");
  }, 60_000);
});

const STATUS = {
  version: 1,
  startedAt: "2026-12-09T09:00:00.000Z",
  lastReading: {
    at: "2026-12-09T10:00:00.000Z",
    state: "unhealthy",
    detail: "the health endpoint did not answer within 10 seconds",
    version: null,
    uptimeSeconds: null,
    lastTickAt: null,
  },
  steps: [
    { at: "2026-12-09T09:58:00.000Z", kind: "graceful-restart", detail: "graceful restart of the heart: …" },
    { at: "2026-12-09T10:00:00.000Z", kind: "forced-restart", detail: "forced restart of the heart: …" },
  ],
  crashes: 3,
  ladder: { rung: "forced", since: "2026-12-09T10:00:00.000Z", reason: "unhealthy" },
  heartStartedAt: null,
};

describe("boros watchdog status", () => {
  it("prints the last health reading, the last ladder steps and the crash count from the status file", () => {
    const t = setup();
    mkdirSync(watchdogDir(t.home), { recursive: true });
    writeFileSync(join(watchdogDir(t.home), "status.json"), JSON.stringify(STATUS));
    const text = formatWatchdogStatus(readWatchdogStatus(t.home), new Date("2026-12-09T10:00:30Z"));
    expect(text).toContain(
      "Last health reading 2026-12-09T10:00:00.000Z: unhealthy, the health endpoint did not answer within 10 seconds",
    );
    expect(text).toContain("Heart crashes: 3");
    expect(text).toContain("forced-restart  forced restart of the heart");
    expect(text).toContain("graceful-restart");
    expect(text).not.toContain("[warn]");
  });

  it("warns when the last reading is old: the watchdog may not run", () => {
    const text = formatWatchdogStatus(parseWatchdogStatus(STATUS), new Date("2026-12-09T10:30:00Z"));
    expect(text).toContain("[warn] no reading for 30 minutes");
  });

  it("says when there is no status yet", () => {
    const t = setup();
    expect(formatWatchdogStatus(readWatchdogStatus(t.home), new Date())).toMatch(/no status yet/);
  });

  it("rejects a status file of another shape", () => {
    expect(parseWatchdogStatus({ ...STATUS, version: 2 })).toBeNull();
    expect(parseWatchdogStatus({ ...STATUS, ladder: null })).toBeNull();
  });
});

describe("boros watchdog restart", () => {
  it("leaves a restart request and reports when the watchdog took it", async () => {
    const t = setup();
    const dir = watchdogDir(t.home);
    mkdirSync(dir, { recursive: true });
    let now = new Date("2026-12-09T10:00:00Z").getTime();
    const result = await requestWatchdogRestart({
      home: t.home,
      now: () => new Date(now),
      sleep: async (ms) => {
        // The fake watchdog takes the request on its poll.
        expect(existsSync(join(dir, "restart-request"))).toBe(true);
        writeFileSync(
          join(dir, "status.json"),
          JSON.stringify({
            ...STATUS,
            steps: [
              ...STATUS.steps,
              { at: new Date(now).toISOString(), kind: "restart-requested", detail: "" },
            ],
          }),
        );
        now += ms;
      },
    });
    expect(result).toEqual({ ok: true, text: "the watchdog is restarting the heart (graceful restart)" });
  });

  it("says so when the watchdog does not take the request", async () => {
    const t = setup();
    mkdirSync(watchdogDir(t.home), { recursive: true });
    let now = 0;
    const result = await requestWatchdogRestart({
      home: t.home,
      now: () => new Date(now),
      sleep: async (ms) => {
        now += ms;
      },
      waitMs: 2000,
    });
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/did not take the request/);
  });

  it("refuses when the watchdog is not installed", async () => {
    const t = setup();
    const result = await requestWatchdogRestart({
      home: t.home,
      now: () => new Date(),
      sleep: async () => {},
    });
    expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/not installed/) });
  });
});

describe("boros watchdog rollback", () => {
  /** A fake watchdog that takes the rollback request on its poll and records `step`. */
  async function rollback(step: { kind: string; detail: string }) {
    const t = setup();
    const dir = watchdogDir(t.home);
    mkdirSync(dir, { recursive: true });
    let now = new Date("2026-12-12T10:00:00Z").getTime();
    let asked = false;
    const result = await requestWatchdogRollback({
      home: t.home,
      now: () => new Date(now),
      sleep: async (ms) => {
        asked ||= existsSync(join(dir, "rollback-request"));
        writeFileSync(
          join(dir, "status.json"),
          JSON.stringify({
            ...STATUS,
            steps: [...STATUS.steps, { at: new Date(now).toISOString(), ...step }],
          }),
        );
        now += ms;
      },
    });
    return { result, asked };
  }

  it("asks the watchdog for a rollback and reports where the release goes back to", async () => {
    const { result, asked } = await rollback({
      kind: "rollback",
      detail: "v0.4.36 was rolled back by hand (boros watchdog rollback): boros goes back to v0.4.35",
    });
    expect(asked).toBe(true);
    expect(result).toEqual({
      ok: true,
      text: expect.stringContaining("boros goes back to v0.4.35"),
    });
  });

  it("reports why the watchdog would not roll back", async () => {
    const { result } = await rollback({
      kind: "rollback-refused",
      detail: "boros watchdog rollback of v0.4.36: v0.4.36 is already blocked",
    });
    expect(result).toEqual({ ok: false, text: expect.stringContaining("already blocked") });
  });

  it("refuses when the watchdog is not installed", async () => {
    const t = setup();
    const result = await requestWatchdogRollback({
      home: t.home,
      now: () => new Date(),
      sleep: async () => {},
    });
    expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/not installed/) });
  });
});
