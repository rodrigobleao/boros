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
