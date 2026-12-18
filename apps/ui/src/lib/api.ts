import { type BreakerView, SafetyState, SloReportView } from "@boros/shared";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly elevation = false,
  ) {
    super(message);
  }
}

async function raw<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const text = await res.text();
  const data = text
    ? (() => {
        try {
          return JSON.parse(text);
        } catch {
          return text;
        }
      })()
    : null;
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event("boros:unauthenticated"));
    throw new ApiError(
      (data as { error?: string })?.error ?? res.statusText,
      res.status,
      Boolean((data as { elevation?: boolean })?.elevation),
    );
  }
  return data as T;
}

/** Calls the heart. Sensitive actions answer 403 + elevation: confirm with Face ID / Touch ID and retry once. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    return await raw<T>(method, path, body);
  } catch (e) {
    if (e instanceof ApiError && e.elevation) {
      await confirmWithPasskey();
      return raw<T>(method, path, body);
    }
    throw e;
  }
}

export async function confirmWithPasskey(): Promise<void> {
  const options = await raw<Parameters<typeof startAuthentication>[0]["optionsJSON"]>(
    "POST",
    "/api/auth/login/options",
  );
  const response = await startAuthentication({ optionsJSON: options });
  await raw("POST", "/api/auth/login", { response });
}

export async function registerPasskey(pairingCode: string | undefined): Promise<void> {
  const options = await raw<Parameters<typeof startRegistration>[0]["optionsJSON"]>(
    "POST",
    "/api/auth/register/options",
    { pairingCode },
  );
  const response = await startRegistration({ optionsJSON: options });
  await raw("POST", "/api/auth/register", { response, device: navigator.userAgent.slice(0, 80) });
}

export async function enablePush(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return false;
  const reg = await navigator.serviceWorker.ready;
  const { key } = await raw<{ key: string }>("GET", "/api/push/key");
  const padding = "=".repeat((4 - (key.length % 4)) % 4);
  const bytes = Uint8Array.from(atob((key + padding).replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  await raw("POST", "/api/push/subscribe", sub.toJSON());
  return true;
}

/**
 * boros's SLOs over their window (GET /api/slo, card 1200), checked against the shared schema; null while the heart
 * has not computed them yet (503).
 */
export async function fetchSloReport(): Promise<SloReportView | null> {
  try {
    return SloReportView.parse(await raw<unknown>("GET", "/api/slo"));
  } catch (e) {
    if (e instanceof ApiError && e.status === 503) return null;
    throw e;
  }
}

/** A project's circuit breaker in a safety state; a project the heart does not list reads as closed. */
function breakerOf(state: SafetyState, project: string): BreakerView {
  return (
    state.projects.find((p) => p.project === project)?.breaker ?? {
      state: "closed",
      cause: null,
      openedAt: null,
      halfOpenAt: null,
      trial: null,
    }
  );
}

/** A project's circuit breaker (GET /api/safety), checked against the shared schema. */
export async function fetchBreaker(project: string): Promise<BreakerView> {
  return breakerOf(SafetyState.parse(await api<unknown>("GET", "/api/safety")), project);
}

/**
 * Close a project's circuit breaker by hand (POST /api/safety/breakers/:project/close, card 1428), as `boros breaker
 * close` does; returns the breaker as the heart left it.
 */
export async function closeBreaker(project: string): Promise<BreakerView> {
  const res = await api<{ safety: unknown }>(
    "POST",
    `/api/safety/breakers/${encodeURIComponent(project)}/close`,
  );
  return breakerOf(SafetyState.parse(res.safety), project);
}
