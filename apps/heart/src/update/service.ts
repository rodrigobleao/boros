import { spawn } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
 * Restarts the agent from its plist file (launchd caches the definition: KeepAlive alone would start the old one).
 * Detached in its own session, so it survives the bootout of the heart that asks for it.
 */
export function relaunchDetached(service: LaunchdService): void {
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      'sleep 2; launchctl bootout "$1/$2"; launchctl bootstrap "$1" "$3"',
      "sh",
      service.domain,
      service.label,
      service.plist,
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
