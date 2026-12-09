import { execa } from "execa";
import { z } from "zod";
import type { QuotaReading, QuotaWindowReading } from "./types";

/** A JSON-RPC line transport to `codex app-server`: the real one spawns the binary, tests pass a fake. */
export interface AppServerConnection {
  send(message: unknown): void;
  lines: AsyncIterable<string>;
  close(): void;
}

export type AppServerConnect = () => AppServerConnection;

const TIMEOUT_MS = 20_000;

const Window = z
  .object({
    usedPercent: z.number().nullish(),
    windowDurationMins: z.number().nullish(),
    resetsAt: z.number().nullish(),
  })
  .nullish();

const Response = z.object({
  id: z.number(),
  result: z.object({ rateLimits: z.object({ primary: Window, secondary: Window }) }).optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

function reading(w: z.infer<typeof Window>): QuotaWindowReading | null {
  if (!w) return null;
  return {
    usedPct: w.usedPercent ?? null,
    windowMinutes: w.windowDurationMins ?? null,
    // Codex reports epoch seconds.
    resetsAt: w.resetsAt != null ? new Date(w.resetsAt * 1000).toISOString() : null,
  };
}

/** Spawns `codex app-server` (JSON lines over stdio). */
export const spawnAppServer: AppServerConnect = () => {
  const child = execa("codex", ["app-server"], {
    reject: false,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  // A missing binary makes the child's promise settle with an error: the read then times out or ends, both reported.
  child.catch(() => {});
  return {
    send: (m) => {
      child.stdin?.write(`${JSON.stringify(m)}\n`);
    },
    lines: child.iterable({ from: "stdout" }) as AsyncIterable<string>,
    close: () => {
      child.stdin?.end();
      child.kill("SIGTERM");
    },
  };
};

/**
 * Reads the plan's rate-limit windows with `account/rateLimits/read` over `codex app-server`: primary = session,
 * secondary = weekly. Starts no model turn. Throws when the binary is missing, the read times out or the shape is
 * unknown; the caller keeps its previous reading.
 */
export async function readCodexLimits(
  connect: AppServerConnect = spawnAppServer,
  timeoutMs = TIMEOUT_MS,
): Promise<QuotaReading> {
  const conn = connect();
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`codex app-server did not answer in ${timeoutMs} ms`)),
        timeoutMs,
      );
    });
    const exchange = (async (): Promise<QuotaReading> => {
      conn.send({
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "boros", title: "boros", version: "0" } },
      });
      conn.send({ method: "initialized", params: {} });
      conn.send({ id: 2, method: "account/rateLimits/read" });
      for await (const line of conn.lines) {
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          continue;
        }
        const id = (raw as { id?: unknown } | null)?.id;
        if (id !== 2) continue;
        const parsed = Response.safeParse(raw);
        if (!parsed.success) throw new Error("codex app-server returned an unknown rate-limit shape");
        if (parsed.data.error || !parsed.data.result)
          throw new Error(parsed.data.error?.message ?? "codex app-server refused the rate-limit read");
        const { primary, secondary } = parsed.data.result.rateLimits;
        return { session: reading(primary), weekly: reading(secondary) };
      }
      throw new Error("codex app-server ended without answering");
    })();
    return await Promise.race([exchange, timeout]);
  } finally {
    clearTimeout(timer);
    conn.close();
  }
}
