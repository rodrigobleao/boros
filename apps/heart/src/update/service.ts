import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Only node built-ins: the deploy guard uses this module before anything else of the heart loads.

/** The heart's plist before it was pointed at the release checkout, kept to undo a migration that fails. */
export const PREVIOUS_PLIST = "heart.plist.previous";

/** A launchd agent: its label, its plist file and the user's domain (`gui/<uid>`). */
export interface LaunchdService {
  label: string;
  plist: string;
  domain: string;
}

/** What pointing the service at another checkout did; `backup` restores the previous plist. */
export type ServiceSwitch = { ok: true; backup: string } | { ok: false; why: string };

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The heart's plist with every path of checkout `from` (its program, working directory and BOROS_REPO_DIR) moved to
 * checkout `to`. The same text when the plist does not run from `from`.
 */
export function pointPlistAt(plistXml: string, from: string, to: string): string {
  const a = xml(from.replace(/\/+$/, ""));
  const b = xml(to.replace(/\/+$/, ""));
  return plistXml
    .split(`<string>${a}/`)
    .join(`<string>${b}/`)
    .split(`<string>${a}</string>`)
    .join(`<string>${b}</string>`);
}

/**
 * The relaunch, as a shell script: `$1` the user's domain, `$2` the label, `$3` the plist, `$4` launchctl, `$5` the
 * log, `$6` seconds to wait first. `bootout` returns before the job is gone, and a `bootstrap` meanwhile fails and
 * would leave the agent unloaded: it waits for the job to go, and retries until the agent is loaded again, for as long
 * as it takes (a notification tells the user after 5 failures). Every step is logged with its time.
 */
const RELAUNCH_SCRIPT = `
say() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >> "$log"; }
loaded() { "$launchctl" print "$domain/$label" >/dev/null 2>&1; }
domain=$1 label=$2 plist=$3 launchctl=$4 log=$5
sleep "$6"
n=0
while :; do
  if loaded; then
    say "bootout of $label"
    out=$("$launchctl" bootout "$domain/$label" 2>&1) || say "bootout answered $?: $out"
    i=0
    while loaded && [ "$i" -lt 120 ]; do sleep 0.5; i=$((i + 1)); done
    if loaded; then say "bootout: $label is still loaded"; else say "bootout done: $label is unloaded"; fi
  fi
  say "bootstrap of $plist"
  if out=$("$launchctl" bootstrap "$domain" "$plist" 2>&1); then
    say "bootstrap done: $label is loaded"
    exit 0
  fi
  n=$((n + 1))
  say "bootstrap failed (try $n): $out"
  if [ "$n" -eq 5 ]; then
    /usr/bin/osascript -e 'display notification "launchd does not load the heart: boros keeps trying" with title "boros" sound name "Basso"' >/dev/null 2>&1
  fi
  if [ "$n" -lt 30 ]; then sleep "$n"; else sleep 30; fi
done
`;

export interface RelaunchOptions {
  /** Where the script logs its steps (see move-log.ts). Default: nowhere. */
  log?: string;
  /** Tests replace launchctl and shorten the wait. */
  launchctl?: string;
  delaySeconds?: number;
}

/**
 * Restarts the agent from its plist file (launchd caches the definition: KeepAlive alone would start the old one).
 * Detached in its own session, so it survives the bootout of the heart that asks for it. The heart must not exit by
 * itself meanwhile: KeepAlive would start the old definition again before the bootout.
 */
export function relaunchDetached(service: LaunchdService, options: RelaunchOptions = {}): void {
  const log = options.log ?? "/dev/null";
  if (options.log) mkdirSync(dirname(options.log), { recursive: true });
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      RELAUNCH_SCRIPT,
      "sh",
      service.domain,
      service.label,
      service.plist,
      options.launchctl ?? "launchctl",
      log,
      String(options.delaySeconds ?? 2),
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
}

/**
 * Points the agent at checkout `to` instead of `from`: keeps the previous plist in `home`, rewrites it and, when
 * `relaunch` is given, restarts the agent from it.
 */
export function switchService(
  service: LaunchdService,
  o: { from: string; to: string; home: string; relaunch?: (s: LaunchdService) => void },
): ServiceSwitch {
  if (!existsSync(service.plist)) return { ok: false, why: `no launchd agent at ${service.plist}` };
  const before = readFileSync(service.plist, "utf8");
  const after = pointPlistAt(before, o.from, o.to);
  if (after === before && !before.includes(`<string>${xml(o.to)}/`))
    return { ok: false, why: `${service.plist} does not start the heart from ${o.from}` };
  const backup = join(o.home, PREVIOUS_PLIST);
  copyFileSync(service.plist, backup);
  writeFileSync(service.plist, after);
  o.relaunch?.(service);
  return { ok: true, backup };
}

/** Puts back the plist a migration replaced. */
export function restorePlist(backup: string, plist: string): boolean {
  if (!existsSync(backup)) return false;
  copyFileSync(backup, plist);
  return true;
}
