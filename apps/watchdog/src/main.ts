import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { linkIncidentsFolder, readConfig, type WatchdogConfig } from "./config";
import { httpHealthClient } from "./health";
import { launchctl } from "./launchctl";
import { macNotifier, notify, webPushLoaded, webPushSender } from "./notify";
import { allowIncidentsWrites } from "./sandbox";
import { loadStatus } from "./status";
import { waitingVolume } from "./volume";
import { Watchdog } from "./watchdog";

/** How often the watchdog wakes: restart requests are taken this fast, health is read every 30 seconds. */
const POLL_MS = 5_000;

function logger(file: string): (line: string) => void {
  return (line) => {
    const text = `${new Date().toISOString()} ${line}\n`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, text);
    } catch (e) {
      // The launchd agent's stderr is the last place left to say it.
      process.stderr.write(`cannot write ${file}: ${e instanceof Error ? e.message : String(e)}\n${text}`);
    }
  };
}

/** The secret values the watchdog can read (the CLI token, the VAPID private key), masked in the repair agent's brief. */
function knownSecrets(config: WatchdogConfig): string[] {
  const out: string[] = [];
  try {
    out.push(readFileSync(config.tokenFile, "utf8").trim());
  } catch {
    // No token file: nothing to mask.
  }
  try {
    const vapid: unknown = JSON.parse(readFileSync(config.vapidFile, "utf8"));
    const key =
      typeof vapid === "object" && vapid !== null ? (vapid as Record<string, unknown>).privateKey : null;
    if (typeof key === "string") out.push(key);
  } catch {
    // No VAPID keys: nothing to mask.
  }
  return out.filter(Boolean);
}

function start(config: WatchdogConfig): void {
  const log = logger(config.logFile);
  const now = () => new Date();
  try {
    // Every incident writer goes through <stateDir>/incidents, linked to the configured folder. Only a configured
    // folder opens to the repair sandbox: the default one stays out of its reach.
    allowIncidentsWrites(linkIncidentsFolder(config));
  } catch (e) {
    // The watchdog must keep supervising the heart: its incidents stay in <stateDir>/incidents meanwhile.
    log(`incidents folder: ${e instanceof Error ? e.message : String(e)}`);
  }
  const watchdog = new Watchdog({
    now,
    health: httpHealthClient({ url: config.healthUrl, tokenFile: config.tokenFile }),
    launchctl,
    heartService: config.heartService,
    notify: (title, body) =>
      notify(
        {
          vapidFile: config.vapidFile,
          subscriptionsFile: config.subscriptionsFile,
          push: webPushSender,
          desktop: macNotifier,
          log,
        },
        title,
        body,
      ),
    log,
    waitingFor: () => waitingVolume(config.waitStatusFile),
    stateDir: config.stateDir,
    status: loadStatus(config.stateDir, now()),
    repair: {
      ...(config.repairCommand ? { command: config.repairCommand } : {}),
      watchdogLog: config.logFile,
      secrets: () => knownSecrets(config),
      deniedReads: [config.tokenFile, config.vapidFile, config.subscriptionsFile],
    },
  });
  log(`watchdog started for ${config.heartService} (${config.healthUrl})`);
  let busy = false;
  const poll = async () => {
    if (busy) return;
    busy = true;
    try {
      await watchdog.poll();
    } catch (e) {
      log(`poll failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    } finally {
      busy = false;
    }
  };
  void poll();
  setInterval(() => void poll(), POLL_MS);
  process.on("SIGTERM", () => {
    log("watchdog stopped (SIGTERM)");
    process.exit(0);
  });
}

/**
 * `node watchdog.cjs <config.json>` runs the watchdog; `node watchdog.cjs --check` only proves that this copy loads
 * on its own (every module it needs is in the bundle).
 */
function main(argv: string[]): void {
  const [arg] = argv;
  if (arg === "--check") {
    if (!webPushLoaded()) {
      process.stderr.write("watchdog: web-push is missing from this copy\n");
      process.exitCode = 1;
      return;
    }
    process.stdout.write("watchdog ok\n");
    return;
  }
  if (!arg) {
    process.stderr.write("usage: watchdog <config.json> | --check\n");
    process.exitCode = 2;
    return;
  }
  start(readConfig(arg));
}

main(process.argv.slice(2));
