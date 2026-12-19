import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HealthResult } from "./health";
import { EPISODES_DIR, heartLogFiles, type IncidentFile, logTail, maskSecrets } from "./incident-file";
import { INCIDENTS_DIR } from "./restore";
import { emptyStatus } from "./status";
import { tempDir } from "./test-support";
import { EPISODE_QUIET_MS, RUNG_WAIT_MS, Watchdog } from "./watchdog";

const SERVICE = "gui/501/dev.boros.heart";
const MIN = 60_000;
const TIMEOUT: HealthResult = { ok: false, error: "the health endpoint did not answer within 10 seconds" };

/** A watchdog on a fake clock whose heart log holds a secret. */
function setup() {
  const dir = tempDir("incidents");
  const heartLog = join(dir, "heart.err.log");
  writeFileSync(
    heartLog,
    [
      "boot ok",
      "calling GitHub with Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123",
      "mail sent to someone@example.com",
      "TypeError: cannot read tick",
    ].join("\n"),
  );
  let now = new Date("2026-12-12T10:00:00Z").getTime();
  let health: (at: Date) => HealthResult = () => TIMEOUT;
  let print = "last exit code = 0";
  const status = emptyStatus(new Date(now));
  status.release = { version: "0.4.7", since: null, previous: "0.4.6" };
  const watchdog = new Watchdog({
    now: () => new Date(now),
    health: async () => health(new Date(now)),
    launchctl: async (args) => ({ ok: true, detail: args[0] === "print" ? print : "" }),
    heartService: SERVICE,
    notify: async () => {},
    log: () => {},
    waitingFor: () => null,
    stateDir: dir,
    status,
    volume: { missing: () => null, image: () => null, mount: async () => ({ ok: true, detail: "" }) },
    disk: { free: () => null, clean: async () => ({ freed: [], problems: [] }) },
    backups: null,
    logFiles: [heartLog],
  });
  const files = (): IncidentFile[] => {
    const folder = join(dir, INCIDENTS_DIR, EPISODES_DIR);
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .sort()
      .map((f) => JSON.parse(readFileSync(join(folder, f), "utf8")) as IncidentFile);
  };
  return {
    dir,
    watchdog,
    files,
    advance: (ms: number) => {
      now += ms;
    },
    answer: (f: (at: Date) => HealthResult) => {
      health = f;
    },
    healthy: (uptimeSeconds = 3600) => {
      health = (at) => ({
        ok: true,
        facts: {
          version: "0.4.7",
          uptimeSeconds,
          lastTickAt: new Date(at.getTime() - 10_000).toISOString(),
          runningCards: 0,
          update: { state: "idle", drainDeadline: null },
        },
      });
    },
    crashedBefore: (exit: string) => {
      print = exit;
    },
  };
}

describe("the watchdog's incident files (HEART-172)", () => {
  it("writes an incident file with time, steps taken, masked log tail and versions on a ladder step", async () => {
    const t = setup();
    await t.watchdog.check();
    const [incident, ...more] = t.files();
    expect(more).toEqual([]);
    expect(incident).toMatchObject({
      version: 1,
      source: "watchdog",
      at: "2026-12-12T10:00:00.000Z",
      kind: "graceful-restart",
      steps: [{ at: "2026-12-12T10:00:00.000Z", kind: "graceful-restart" }],
      versions: { heart: "0.4.7", previousHeart: "0.4.6", node: process.version },
    });
    expect(incident?.logTail).toEqual([
      "heart.err.log: boot ok",
      "heart.err.log: calling GitHub with Authorization: Bearer ***",
      "heart.err.log: mail sent to <email>",
      "heart.err.log: TypeError: cannot read tick",
    ]);
    expect(JSON.stringify(incident)).not.toContain("ghp_");
  });

  it("keeps every step of one episode in the same file, one incident however far the ladder climbs", async () => {
    const t = setup();
    await t.watchdog.check();
    t.advance(RUNG_WAIT_MS);
    await t.watchdog.check();
    t.healthy();
    t.advance(MIN);
    await t.watchdog.check();
    const files = t.files();
    expect(files).toHaveLength(1);
    expect(files[0]?.steps.map((s) => s.kind)).toEqual([
      "graceful-restart",
      "forced-restart",
      "healthy-again",
    ]);
  });

  it("writes the episode's file again after the heart removed it, under the same id", async () => {
    const t = setup();
    await t.watchdog.check();
    const id = t.files()[0]?.id;
    const folder = join(t.dir, INCIDENTS_DIR, EPISODES_DIR);
    for (const f of readdirSync(folder)) rmSync(join(folder, f));
    t.advance(RUNG_WAIT_MS);
    await t.watchdog.check();
    expect(t.files().map((f) => [f.id, f.steps.length])).toEqual([[id, 2]]);
  });

  it("starts a new episode once the heart stayed healthy after the last one", async () => {
    const t = setup();
    await t.watchdog.check();
    t.healthy();
    t.advance(MIN);
    await t.watchdog.check();
    t.advance(EPISODE_QUIET_MS);
    await t.watchdog.check();
    t.answer(() => TIMEOUT);
    t.advance(MIN);
    await t.watchdog.check();
    expect(t.files().map((f) => f.steps.length)).toEqual([2, 1]);
  });

  it("records a crash of the heart as an incident", async () => {
    const t = setup();
    t.healthy(3600);
    await t.watchdog.check();
    t.crashedBefore("last exit code = 1");
    t.advance(5 * MIN);
    t.healthy(10);
    await t.watchdog.check();
    expect(t.files().map((f) => f.kind)).toEqual(["crash"]);
  });

  it("writes no incident for a restart the user asked for", async () => {
    const t = setup();
    t.healthy();
    writeFileSync(join(t.dir, "restart-request"), "");
    await t.watchdog.poll();
    expect(t.files()).toEqual([]);
  });
});

describe("masking a log line", () => {
  it("masks tokens, secrets, credentials in URLs and e-mail addresses", () => {
    const line = [
      "token=abc123def",
      '"password": "hunter2"',
      "https://me:s3cret@github.com/x",
      "sk-ant-abcdefghijklmnop1234",
      "a".repeat(64),
      "github_pat_ABCDEFGHIJKLMNOPQRSTUV_123",
      "me@example.org",
    ].join(" ");
    const masked = maskSecrets(line);
    for (const secret of [
      "abc123def",
      "hunter2",
      "s3cret",
      "sk-ant",
      "a".repeat(64),
      "github_pat_",
      "me@example",
    ])
      expect(masked).not.toContain(secret);
  });

  it("keeps commit shas readable", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(maskSecrets(`at ${sha}`)).toBe(`at ${sha}`);
  });
});

describe("the heart's logs", () => {
  it("reads the log paths from the heart's launchd plist", () => {
    const dir = tempDir("plist");
    const plist = join(dir, "dev.boros.heart.plist");
    writeFileSync(
      plist,
      "<plist><dict><key>StandardOutPath</key><string>/logs/out.log</string><key>StandardErrorPath</key><string>/logs/a&amp;b.log</string></dict></plist>",
    );
    expect(heartLogFiles(plist)).toEqual(["/logs/a&b.log", "/logs/out.log"]);
    expect(heartLogFiles(join(dir, "missing.plist"))).toEqual([]);
  });

  it("keeps only the last lines of each log and skips a missing one", () => {
    const dir = tempDir("tail");
    const log = join(dir, "heart.log");
    writeFileSync(log, Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n"));
    expect(logTail([join(dir, "missing.log"), log], 3)).toEqual([
      "heart.log: line 97",
      "heart.log: line 98",
      "heart.log: line 99",
    ]);
  });
});
