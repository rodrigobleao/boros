import type { ChatMessage } from "@boros/shared";
import clsx from "clsx";
import type { ReactNode } from "react";
import { type OutboxEntry, sendMark } from "../../lib/chat-outbox";
import { stripQuestionsBlocks } from "../../lib/questions";
import { CardText } from "../CardLink";
import { Questions } from "../QuestionsForm";
import { Markdown } from "./Markdown";
import { MessageMeta } from "./MessageMeta";

const BUBBLE = "w-fit min-w-0 max-w-[min(44rem,90%)] rounded-2xl px-4 py-2";
const REPLY = `${BUBBLE} mr-auto bg-surface`;

/** A message with its time and copy button; focusable by pointer, so a tap shows the time on touch. */
function Message({
  at,
  text,
  end,
  children,
}: {
  at: string;
  text: string;
  end?: boolean;
  children: ReactNode;
}) {
  return (
    <article tabIndex={-1} className={clsx("message flex flex-col gap-1", end ? "items-end" : "items-start")}>
      {children}
      <MessageMeta at={at} text={text} />
    </article>
  );
}

function UserBubble({
  at,
  text,
  mark,
  children,
}: {
  at: string;
  text: string;
  mark: "" | "✓" | "✓✓";
  children?: ReactNode;
}) {
  return (
    <Message at={at} text={text} end>
      <div className={`${BUBBLE} bg-accent text-on-accent`}>
        <Markdown text={text} plain />
        {mark && (
          <span
            role="img"
            aria-label={mark === "✓" ? "Sending" : "Sent"}
            className="block text-right text-xs leading-none opacity-80"
          >
            {mark}
          </span>
        )}
      </div>
      {children}
    </Message>
  );
}

/** A stored message; tool calls are rendered together, by ToolGroup. */
export function StoredMessage({ message: m, ended }: { message: ChatMessage; ended: boolean }) {
  switch (m.role) {
    case "tool":
      return null;
    case "system":
      return (
        <Message at={m.at} text={m.text}>
          <p className="w-full whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-sm">
            <CardText text={m.text} />
          </p>
        </Message>
      );
    case "user":
      return <UserBubble at={m.at} text={m.text} mark="✓✓" />;
    case "assistant": {
      const text = m.questions ? stripQuestionsBlocks(m.text) : m.text;
      return (
        <Message at={m.at} text={text || m.text}>
          <div className={REPLY}>
            <Markdown text={text} />
            {m.questions && <Questions sessionId={m.sessionId} groups={m.questions} disabled={ended} />}
          </div>
        </Message>
      );
    }
  }
}

/** A sent message the heart has not echoed yet, or could not receive. */
export function LocalMessage({ entry, onResend }: { entry: OutboxEntry; onResend: () => void }) {
  return (
    <UserBubble at={new Date(entry.sentAt).toISOString()} text={entry.text} mark={sendMark(entry.state)}>
      {entry.state.status === "failed" && (
        <div className="flex max-w-[90%] items-center gap-2 text-sm">
          <span role="alert" className="text-danger">
            Not sent: {entry.state.error}
          </span>
          <button
            type="button"
            onClick={onResend}
            className="shrink-0 rounded-lg border border-border px-2 py-1 hover:text-hover hover:border-hover transition-colors"
          >
            Resend
          </button>
        </div>
      )}
    </UserBubble>
  );
}

export function TypingBubble() {
  return (
    <div role="status" aria-label="Writing a reply" className={`${REPLY} typing py-3`}>
      <span aria-hidden="true">.</span>
      <span aria-hidden="true">.</span>
      <span aria-hidden="true">.</span>
    </div>
  );
}
