import type { ChatMessage } from "@boros/shared";
import clsx from "clsx";
import { useId, useState } from "react";
import { TOOL_GROUP_WORD, toolGroupLabel } from "../../lib/chat-groups";
import { toolLine } from "../../lib/chat-view";

function ToolCall({ text }: { text: string }) {
  const { name, summary } = toolLine(text);
  return (
    <details className="tool-call text-xs">
      <summary className="flex min-h-6 cursor-pointer items-center gap-1.5 hover:text-hover transition-colors">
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

/** Consecutive tool calls, folded into one word until asked for: a tap opens the list. */
export function ToolGroup({ calls }: { calls: ChatMessage[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="px-1 text-muted">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={toolGroupLabel(calls.length)}
        onClick={() => setOpen(!open)}
        className={clsx(
          "inline-flex min-h-6 items-center gap-1 text-xs underline decoration-dotted underline-offset-2 hover:text-hover transition-colors",
          open && "text-hover",
        )}
      >
        {TOOL_GROUP_WORD}
        <span aria-hidden="true" className="opacity-70">
          {calls.length}
        </span>
      </button>
      <ul id={id} hidden={!open} className="mt-1 space-y-1 pl-3">
        {calls.map((call) => (
          <li key={call.id}>
            <ToolCall text={call.text} />
          </li>
        ))}
      </ul>
    </div>
  );
}
