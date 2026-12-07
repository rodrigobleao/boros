import { useLayoutEffect, useRef, useState } from "react";
import { itemKey } from "../../lib/chat-groups";
import type { TimelineItem } from "../../lib/chat-outbox";
import { isAtEnd, jumped, jumpLabel, onScroll, onTimeline, START } from "../../lib/chat-scroll";

/** Wires the chat's scroll box to the decisions in lib/chat-scroll. */
export function useStickyScroll({
  chat,
  loaded,
  items,
  typing,
}: {
  chat: string | undefined;
  loaded: boolean;
  items: TimelineItem[];
  typing: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const state = useRef(START);
  const [jump, setJump] = useState<string | null>(null);

  const toEnd = () => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atEnd.current = true;
  };

  const measure = () => {
    if (!box.current) return;
    atEnd.current = isAtEnd(box.current);
    state.current = onScroll(state.current, atEnd.current);
    setJump(jumpLabel(state.current));
  };

  // Heights also change without a scroll event. A shorter box (the keyboard, a pending action) keeps a user who was
  // at the end there; other changes (a tool group opening) only update where they are. The observer reports after
  // the layout effect below has run, so that effect still sees where the user was before a new message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each chat has its own list element
  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      if (atEnd.current && entries.some((e) => e.target === box.current)) toEnd();
      measure();
    });
    if (box.current) observer.observe(box.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [chat]);

  const arrivals = items.map((item) => ({
    key: itemKey(item),
    from: item.kind === "stored" ? item.message.role : ("local" as const),
  }));
  const signature = arrivals.map((a) => a.key).join(" ");

  // biome-ignore lint/correctness/useExhaustiveDependencies: act only when the timeline itself changes
  useLayoutEffect(() => {
    const r = onTimeline(state.current, { chat, loaded, items: arrivals, atEnd: atEnd.current });
    state.current = r.state;
    if (r.scroll) toEnd();
    setJump(jumpLabel(r.state));
  }, [chat, loaded, signature, typing]);

  return {
    box,
    content,
    onScroll: measure,
    jump,
    jumpToEnd: () => {
      toEnd();
      state.current = jumped(state.current);
      setJump(null);
    },
  };
}
