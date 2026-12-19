import type { ChatMessage, ReviewState } from "@boros/shared";
import clsx from "clsx";
import type { ReactNode } from "react";
import { heartGroupLabel } from "../../lib/chat-groups";
import { type OutboxEntry, sendMark } from "../../lib/chat-outbox";
import { stripQuestionsBlocks } from "../../lib/questions";
import { AnalysisReport } from "../AnalysisReport";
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

/** A message that carries an analysis report: the report itself, with its findings to apply one by one. */
function ReportMessage({ message: m, review }: { message: ChatMessage; review: ReviewState }) {
  return (
    <Message at={m.at} text={m.text}>
      <div className="w-full max-w-[min(44rem,100%)]">
        <AnalysisReport chatId={m.sessionId} review={review} />
      </div>
    </Message>
  );
}

/** A stored message; tool calls are rendered together, by ToolGroup. */
export function StoredMessage({ message: m, ended }: { message: ChatMessage; ended: boolean }) {
  if (m.review) return <ReportMessage message={m} review={m.review} />;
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

/**
 * The heart's lines in a head chat, collapsed to one row: they are listed in Activity. A line that carries an analysis
 * report is never collapsed: its report is shown in the chat, after the row of the other lines.
 */
export function HeartLines({ lines }: { lines: ChatMessage[] }) {
  const plain = lines.filter((m) => !m.review);
  return (
    <>
      {plain.length > 0 && (
        <details className="w-full rounded-lg bg-accent-soft px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted">{heartGroupLabel(plain.length)}</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {plain.map((m) => (
              <li key={m.id} className="whitespace-pre-wrap">
                <CardText text={m.text} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {lines.map((m) => m.review && <ReportMessage key={m.id} message={m} review={m.review} />)}
    </>
  );
}

/** Messages written while the head works: they go out when its turn ends, or now. */
export function QueuedMessages({
  queued,
  onSendNow,
  onRemove,
}: {
  queued: readonly { id: string; text: string }[];
  onSendNow: () => void;
  onRemove: (id: string) => void;
}) {
  if (queued.length === 0) return null;
  return (
    <section aria-label="Queued messages" className="flex flex-col items-end gap-1">
      {queued.map((m) => (
        <div key={m.id} className={`${BUBBLE} border border-dashed border-accent bg-surface text-sm`}>
          <p className="whitespace-pre-wrap">{m.text}</p>
          <div className="mt-1 flex justify-end gap-3 text-xs text-muted">
            <span>Waiting for the turn to end</span>
            <button type="button" onClick={onSendNow} className="hover:text-hover">
              Send now
            </button>
            <button type="button" onClick={() => onRemove(m.id)} className="hover:text-hover">
              Remove
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
