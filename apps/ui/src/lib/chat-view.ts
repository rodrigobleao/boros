import type { SessionState } from "@boros/shared";
import type { TimelineItem } from "./chat-outbox";

/** Whether a running session has yet to write any text since the user's last message that reached it. */
export function awaitingReply(state: SessionState | undefined, items: TimelineItem[]): boolean {
  if (state !== "running") return false;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item) continue;
    if (item.kind === "local") {
      if (item.entry.state.status !== "failed") return true;
    } else if (item.message.role === "user") return true;
    else if (item.message.role === "assistant" && item.message.text.trim()) return false;
  }
  return true;
}

/** A tool message is stored as the tool's name, a space and a summary of its input. */
export function toolLine(text: string): { name: string; summary: string } {
  const space = text.indexOf(" ");
  return space === -1
    ? { name: text, summary: "" }
    : { name: text.slice(0, space), summary: text.slice(space + 1) };
}
