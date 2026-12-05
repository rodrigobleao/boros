import type { ChatMode, SessionInfo } from "@boros/shared";

/** Whether a chat has a mode to switch: a project's head chat only. */
export function hasChatMode(session: Pick<SessionInfo, "kind"> | undefined): boolean {
  return session?.kind === "head";
}

/** A head chat the user started is manual until switched. */
export function chatModeOf(session: Pick<SessionInfo, "chatMode"> | undefined): ChatMode {
  return session?.chatMode ?? "manual";
}

export function otherMode(mode: ChatMode): ChatMode {
  return mode === "manual" ? "autonomous" : "manual";
}

/** What the header's switch says about each mode. */
export const CHAT_MODE_HELP: Record<ChatMode, string> = {
  manual: "You answer this chat's questions.",
  autonomous:
    "The judge answers this chat's questions for you and records each answer as a provisional decision.",
};

export type SwitchResult = { kind: "switched"; mode: ChatMode } | { kind: "failed"; notice: string };

/** Ask the heart to switch who answers a head chat's next questions. */
export async function switchChatMode(
  sessionId: string,
  mode: ChatMode,
  request: (method: string, path: string, body?: unknown) => Promise<unknown>,
): Promise<SwitchResult> {
  try {
    await request("POST", `/api/sessions/${sessionId}/mode`, { mode });
    return { kind: "switched", mode };
  } catch (e) {
    return { kind: "failed", notice: `Mode not changed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
