import { readFileSync } from "node:fs";
import type { HealthReport } from "@boros/shared";

/** How long the heart has to answer its health endpoint. */
export const HEALTH_TIMEOUT_MS = 10_000;

/** The fields of the health contract (version 1) the watchdog reads. Unknown fields are ignored. */
export type HealthFacts = Pick<HealthReport, "uptimeSeconds" | "lastTickAt" | "runningCards"> & {
  version: string;
  update: HealthReport["update"];
  /** The heart's write probe of its state database; parseHealth reads a report without one as writable. */
  database?: HealthReport["database"];
};

export type HealthResult = { ok: true; facts: HealthFacts } | { ok: false; error: string };

/** Reads the heart's health once. Never throws: a failure is a result. */
export type HealthClient = () => Promise<HealthResult>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/**
 * The facts in a health response, or why it is not one. The watchdog runs a pinned older copy, so it checks only the
 * fields it reads (contract version 1 only ever adds fields).
 */
export function parseHealth(raw: unknown): HealthResult {
  if (!isObject(raw)) return { ok: false, error: "the health response is not a JSON object" };
  if (raw.contract !== 1) return { ok: false, error: `unknown health contract ${String(raw.contract)}` };
  const { heart, update, uptimeSeconds, lastTickAt, runningCards, database } = raw;
  if (typeof uptimeSeconds !== "number" || uptimeSeconds < 0)
    return { ok: false, error: "the health response has no valid uptimeSeconds" };
  if (lastTickAt !== null && !isTime(lastTickAt))
    return { ok: false, error: "the health response has no valid lastTickAt" };
  if (!isObject(update) || (update.state !== "idle" && update.state !== "updating"))
    return { ok: false, error: "the health response has no valid update state" };
  const drainDeadline = update.drainDeadline;
  if (drainDeadline !== null && !isTime(drainDeadline))
    return { ok: false, error: "the health response has no valid update.drainDeadline" };
  return {
    ok: true,
    facts: {
      version: isObject(heart) && typeof heart.version === "string" ? heart.version : "unknown",
      uptimeSeconds,
      lastTickAt,
      runningCards: typeof runningCards === "number" ? runningCards : 0,
      update: { state: update.state, drainDeadline },
      database: databaseProbe(database),
    },
  };
}

export interface HttpHealthClientOptions {
  url: string;
  tokenFile: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** GET /api/health with the CLI bearer token, read again each time (the heart may create or replace it). */
export function httpHealthClient(o: HttpHealthClientOptions): HealthClient {
  const doFetch = o.fetch ?? fetch;
  return async () => {
    let token: string;
    try {
      token = readFileSync(o.tokenFile, "utf8").trim();
    } catch (e) {
      return {
        ok: false,
        error: `no CLI token at ${o.tokenFile}: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    try {
      const res = await doFetch(o.url, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(o.timeoutMs ?? HEALTH_TIMEOUT_MS),
      });
      if (!res.ok) return { ok: false, error: `the health endpoint answered HTTP ${res.status}` };
      return parseHealth(await res.json());
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      return {
        ok: false,
        error: timedOut
          ? `the health endpoint did not answer within ${(o.timeoutMs ?? HEALTH_TIMEOUT_MS) / 1000} seconds`
          : `the health endpoint is unreachable: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  };
}

/** The database probe of a report: only an explicit `writable: false` reads as not writable. */
function databaseProbe(raw: unknown): HealthReport["database"] {
  if (!isObject(raw) || raw.writable !== false) return { writable: true, error: null };
  return { writable: false, error: typeof raw.error === "string" ? raw.error : null };
}
