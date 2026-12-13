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

/** A head chat's row: a message, a run of tool calls, or a run of heart lines collapsed into one row. */
export type ChatViewRow =
  | ChatRow
  /** Consecutive lines the heart wrote into the chat: they are in Activity, and the chat shows one row. */
  | { kind: "heart"; key: string; lines: ChatMessage[] };

const isHeartLine = (row: ChatRow): row is Extract<ChatRow, { kind: "message" }> =>
  row.kind === "message" && row.item.kind === "stored" && row.item.message.role === "system";

/** `groupTools`, with each run of heart lines (system messages) as one row, keyed by its first line. */
export function groupChat(items: TimelineItem[]): ChatViewRow[] {
  const rows: ChatViewRow[] = [];
  for (const row of groupTools(items)) {
    if (!isHeartLine(row) || row.item.kind !== "stored") {
      rows.push(row);
      continue;
    }
    const prev = rows.at(-1);
    if (prev?.kind === "heart") prev.lines.push(row.item.message);
    else rows.push({ kind: "heart", key: row.key, lines: [row.item.message] });
  }
  return rows;
}

/** What a screen reader and the collapsed row say for a run of heart lines. */
export const heartGroupLabel = (count: number): string =>
  `${count} ${count === 1 ? "heart line" : "heart lines"}, in Activity`;
