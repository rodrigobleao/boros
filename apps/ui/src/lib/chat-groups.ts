import type { ChatMessage } from "@boros/shared";
import type { TimelineItem } from "./chat-outbox";

export type ChatRow =
  | { kind: "message"; key: string; item: TimelineItem }
  | { kind: "tools"; key: string; calls: ChatMessage[] };

export const itemKey = (item: TimelineItem): string =>
  item.kind === "stored" ? item.message.id : item.entry.key;

/** The timeline with each run of consecutive tool calls as one row, keyed by its first call. */
export function groupTools(items: TimelineItem[]): ChatRow[] {
  const rows: ChatRow[] = [];
  for (const item of items) {
    if (item.kind !== "stored" || item.message.role !== "tool") {
      rows.push({ kind: "message", key: itemKey(item), item });
      continue;
    }
    const last = rows.at(-1);
    if (last?.kind === "tools") last.calls.push(item.message);
    else rows.push({ kind: "tools", key: item.message.id, calls: [item.message] });
  }
  return rows;
}

/** The one word a run of tool calls shows as in the chat; the count follows it, small. */
export const TOOL_GROUP_WORD = "Tools";

/** What a screen reader says for a run of tool calls. */
export const toolGroupLabel = (count: number): string =>
  `${count} ${count === 1 ? "tool call" : "tool calls"}`;
