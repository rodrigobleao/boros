import { useSyncExternalStore } from "react";
import { absoluteTime, Clock, relativeTime } from "../../lib/chat-time";
import { CopyButton } from "./CopyButton";

const clock = new Clock(30_000);

/** Under a message: when it was written, and a button to copy it. */
export function MessageMeta({ at, text }: { at: string; text: string }) {
  const now = useSyncExternalStore(clock.subscribe, clock.snapshot);
  return (
    // Inside the log: a ticking label or a button's new text must not be read out as a message.
    <div aria-live="off" className="message-meta flex items-center gap-2">
      <CopyButton text={text} name="message" />
      <time dateTime={at} title={absoluteTime(at)} className="message-time text-xs text-muted">
        {relativeTime(at, now)}
      </time>
    </div>
  );
}
