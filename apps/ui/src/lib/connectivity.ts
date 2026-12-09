import type { ConnectivityState, ServerMessage } from "@boros/shared";

/** Where the heart says whether it reaches the internet (FIX-77). */
export const CONNECTIVITY_PATH = "/api/connectivity";

/** The query key the banner reads and the live message updates. */
export const CONNECTIVITY_KEY = ["connectivity"] as const;

/** Often while offline, so the banner goes as soon as boros is back; seldom otherwise (live messages update it too). */
export function connectivityRefetchMs(state: ConnectivityState | undefined): number {
  return state?.offlineSince ? 15_000 : 60_000;
}

/** The new state a live message carries, or null when the message is about something else. */
export function connectivityFrom(msg: ServerMessage): ConnectivityState | null {
  return msg.type === "connectivity.updated" ? msg.connectivity : null;
}

/** The banner while boros is offline ("Offline since HH:MM …"); null while it is online. */
export function offlineBanner(state: ConnectivityState | undefined): string | null {
  if (!state?.offlineSince) return null;
  const at =
    state.offlineSinceClock ??
    new Date(state.offlineSince).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  const held = state.heldCards > 0 ? ` (${state.heldCards})` : "";
  const queued = state.queuedWrites > 0 ? `, ${state.queuedWrites} GitHub write(s) wait` : "";
  return `Offline since ${at}: running cards are held${held} and nothing new starts${queued}. boros resumes by itself when the connection returns.`;
}
