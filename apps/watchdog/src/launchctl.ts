import { execFile } from "node:child_process";

/** What a command printed and how it ended. Never throws for a non-zero exit. */
export interface CommandOutcome {
  ok: boolean;
  detail: string;
}

/** Runs launchctl with `args`. */
export type Launchctl = (args: string[]) => Promise<CommandOutcome>;

/** The real launchctl. */
export const launchctl: Launchctl = (args) =>
  new Promise((resolve) => {
    execFile("/bin/launchctl", args, { timeout: 60_000 }, (error, stdout, stderr) => {
      const detail = `${String(stdout)}${String(stderr)}`.trim();
      resolve(error ? { ok: false, detail: detail || error.message } : { ok: true, detail });
    });
  });

/**
 * The graceful restart: SIGTERM lets the heart checkpoint its work and exit, launchd's KeepAlive starts it again, and
 * `kickstart` (without -k) starts it when it is not running at all.
 */
export async function gracefulRestart(run: Launchctl, service: string): Promise<CommandOutcome> {
  const term = await run(["kill", "SIGTERM", service]);
  const start = await run(["kickstart", service]);
  return {
    ok: term.ok || start.ok,
    detail: [term.ok ? "" : `kill: ${term.detail}`, start.ok ? "" : `kickstart: ${start.detail}`]
      .filter(Boolean)
      .join("; "),
  };
}

/** The forced restart: `kickstart -k` kills the running heart and starts it again. */
export async function forcedRestart(run: Launchctl, service: string): Promise<CommandOutcome> {
  return run(["kickstart", "-k", service]);
}

/** How long stopping the heart may take before the watchdog gives up waiting. */
export const STOP_WAIT_MS = 60_000;
const STOP_POLL_MS = 1_000;

/** The launchd domain and label of a service target (`gui/<uid>/<label>`). */
export function serviceParts(service: string): { domain: string; label: string } {
  const slash = service.lastIndexOf("/");
  return { domain: service.slice(0, slash), label: service.slice(slash + 1) };
}

/**
 * Stops the service and keeps it stopped (KeepAlive would start it again after a kill): `launchctl bootout` unloads
 * it, then the watchdog waits until launchd no longer knows it. Not ok when it is still loaded after STOP_WAIT_MS.
 */
export async function stopService(
  run: Launchctl,
  service: string,
  sleep: (ms: number) => Promise<void>,
): Promise<CommandOutcome> {
  const out = await run(["bootout", service]);
  for (let waited = 0; ; waited += STOP_POLL_MS) {
    const print = await run(["print", service]);
    if (!print.ok) return { ok: true, detail: "" };
    if (waited >= STOP_WAIT_MS)
      return {
        ok: false,
        detail: `still loaded ${STOP_WAIT_MS / 1000} seconds after launchctl bootout${out.ok ? "" : ` (${out.detail})`}`,
      };
    await sleep(STOP_POLL_MS);
  }
}

/** Loads a service `stopService` unloaded again from its plist, which starts it (RunAtLoad). */
export async function startService(run: Launchctl, service: string, plist: string): Promise<CommandOutcome> {
  const boot = await run(["bootstrap", serviceParts(service).domain, plist]);
  if (boot.ok) return boot;
  // Already loaded (someone else started it): make sure it runs.
  const kick = await run(["kickstart", service]);
  return kick.ok ? kick : { ok: false, detail: `bootstrap: ${boot.detail}; kickstart: ${kick.detail}` };
}
