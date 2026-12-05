import type { ChatMessage } from "@boros/shared";
import { useEffect, useSyncExternalStore } from "react";
import { api } from "../../lib/api";
import { Outbox, type TimelineItem, timeline } from "../../lib/chat-outbox";

const outbox = new Outbox({ request: (method, path, body) => api(method, path, body), now: Date.now });

/** A session's messages together with the ones still on their way, and how to send them. */
export function useChatTimeline(
  sessionId: string | undefined,
  messages: ChatMessage[] | undefined,
): { items: TimelineItem[]; send: (text: string) => void; resend: (key: string) => void } {
  const entries = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  useEffect(() => {
    if (sessionId && messages && entries.length > 0) outbox.settle(sessionId, messages);
  }, [sessionId, messages, entries]);
  return {
    items: timeline(
      messages ?? [],
      entries.filter((e) => e.sessionId === sessionId),
    ),
    send: (text) => {
      if (sessionId) void outbox.send(sessionId, text, messages);
    },
    resend: (key) => void outbox.resend(key, messages),
  };
}
