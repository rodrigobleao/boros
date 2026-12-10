import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { readConfig, type WatchdogConfig } from "./config";
import { httpHealthClient } from "./health";
import { launchctl } from "./launchctl";
import { macNotifier, notify, webPushLoaded, webPushSender } from "./notify";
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

function start(config: WatchdogConfig): void {
  const log = logger(config.logFile);
  const now = () => new Date();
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
