import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { incidentsFolder, linkIncidentsFolder, parseConfig, type WatchdogConfig } from "./config";
import { EPISODES_DIR } from "./incident-file";
import { emptyStatus } from "./status";
import { tempDir } from "./test-support";
import { Watchdog } from "./watchdog";

const BASE = {
  healthUrl: "http://127.0.0.1:7414/api/health",
  tokenFile: "/x/cli-token",
  heartService: "gui/501/dev.boros.heart",
  vapidFile: "/x/vapid.json",
  subscriptionsFile: "/x/subscriptions.json",
  waitStatusFile: "/x/wait.json",
  stateDir: "/x/watchdog",
  logFile: "/x/watchdog.log",
};

function config(stateDir: string, incidentsDir?: string): WatchdogConfig {
  return parseConfig({ ...BASE, stateDir, ...(incidentsDir ? { incidentsDir } : {}) });
}

describe("incidentsDir in the watchdog config", () => {
  it("reads the configured incidents folder", () => {
    expect(config("/x/watchdog", "/elsewhere/incidents").incidentsDir).toBe("/elsewhere/incidents");
  });

  it("defaults to the incidents folder inside the watchdog's folder", () => {
    expect(incidentsFolder(config("/x/watchdog"))).toBe("/x/watchdog/incidents");
  });

  it("rejects a relative incidents folder", () => {
    expect(() => config("/x/watchdog", "incidents")).toThrow(/incidentsDir/);
  });
});

describe("linkIncidentsFolder", () => {
  it("writes the watchdog's incident files to the configured incidents folder", async () => {
    const root = tempDir("config");
    const stateDir = join(root, "watchdog");
    const incidents = join(root, "elsewhere", "incidents");
    const c = config(stateDir, incidents);
    expect(linkIncidentsFolder(c)).toBe(realpathSync(incidents));
    const now = new Date("2026-12-12T10:00:00Z");
    const watchdog = new Watchdog({
      now: () => now,
      health: async () => ({ ok: false, error: "the health endpoint did not answer within 10 seconds" }),
      launchctl: async (args) => ({ ok: true, detail: args[0] === "print" ? "last exit code = 0" : "" }),
      heartService: c.heartService,
      notify: async () => {},
      log: () => {},
      waitingFor: () => null,
      stateDir,
      status: emptyStatus(now),
      volume: { missing: () => null, image: () => null, mount: async () => ({ ok: true, detail: "" }) },
      disk: { free: () => null, clean: async () => ({ freed: [], problems: [] }) },
      backups: null,
      repair: null,
      logFiles: [],
    });
    // Unreachable at the first reading: an urgent heart gets a graceful restart, the episode's first step.
    await watchdog.poll();
    const episodes = join(incidents, EPISODES_DIR);
    expect(existsSync(episodes)).toBe(true);
    expect(readdirSync(episodes).filter((f) => f.endsWith(".json"))).toHaveLength(1);
  });

  it("moves the incidents a previous run left into the configured folder", () => {
    const root = tempDir("config");
    const stateDir = join(root, "watchdog");
    const incidents = join(root, "elsewhere");
    mkdirSync(join(stateDir, "incidents"), { recursive: true });
    writeFileSync(join(stateDir, "incidents", "old.json"), "{}\n");
    linkIncidentsFolder(config(stateDir, incidents));
    expect(readdirSync(incidents)).toEqual(["old.json"]);
    expect(lstatSync(join(stateDir, "incidents")).isSymbolicLink()).toBe(true);
  });

  it("leaves the default incidents folder a real folder", () => {
    const stateDir = join(tempDir("config"), "watchdog");
    expect(linkIncidentsFolder(config(stateDir))).toBeNull();
    expect(lstatSync(join(stateDir, "incidents")).isDirectory()).toBe(true);
  });
});
