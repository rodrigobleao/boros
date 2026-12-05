import type { ChatMessage } from "@boros/shared";
import type { ReactNode } from "react";
import { type OutboxEntry, sendMark } from "../../lib/chat-outbox";
import { toolLine } from "../../lib/chat-view";
import { stripQuestionsBlocks } from "../../lib/questions";
import { Questions } from "../QuestionsForm";
import { Markdown } from "./Markdown";

const BUBBLE = "w-fit min-w-0 max-w-[min(44rem,90%)] rounded-2xl px-4 py-2";
const REPLY = `${BUBBLE} mr-auto bg-surface`;

function UserBubble({ text, mark, children }: { text: string; mark: "" | "✓" | "✓✓"; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-1">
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
    </div>
  );
}

function ToolLine({ text }: { text: string }) {
  const { name, summary } = toolLine(text);
  return (
    <details className="tool-call px-1 text-xs text-muted">
      <summary className="flex cursor-pointer items-center gap-1.5 hover:text-hover transition-colors">
        <span className="tool-arrow" aria-hidden="true">
          ▸
        </span>
        <span className="truncate font-mono">{name}</span>
      </summary>
      <pre className="mt-1 whitespace-pre-wrap break-all rounded-lg bg-raised p-2 font-mono">
        {summary || "No summary stored."}
      </pre>
    </details>
  );
}

export function StoredMessage({ message: m, ended }: { message: ChatMessage; ended: boolean }) {
  switch (m.role) {
    case "tool":
      return <ToolLine text={m.text} />;
    case "system":
      return <p className="whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-sm">{m.text}</p>;
    case "user":
      return <UserBubble text={m.text} mark="✓✓" />;
    case "assistant":
      return (
        <div className={REPLY}>
          <Markdown text={m.questions ? stripQuestionsBlocks(m.text) : m.text} />
          {m.questions && <Questions sessionId={m.sessionId} groups={m.questions} disabled={ended} />}
        </div>
      );
  }
}

/** A sent message the heart has not echoed yet, or could not receive. */
export function LocalMessage({ entry, onResend }: { entry: OutboxEntry; onResend: () => void }) {
  return (
    <UserBubble text={entry.text} mark={sendMark(entry.state)}>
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
