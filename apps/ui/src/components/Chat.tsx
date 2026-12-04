import type { ChatMessage, Command, RuntimeId, SessionInfo, Tier } from "@boros/shared";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useHeart, useMessages } from "../lib/hooks";

const COMMAND_HELP: Record<Command, string> = {
  bite: "Run the next ready card",
  eat: "Run as many cards as the appetite allows",
  rattle: "Status of this project",
  bask: "Pause after the current card",
  shed: "Release a version",
  evolve: "Update the catalog items this project uses",
  strike: "Bring an implementation from another repository",
  milk: "Turn an implementation into a catalog recipe",
  hatch: "Start a new project",
  coil: "Adopt an existing repository",
};

/** Renders text with fenced blocks; BOROS protocol blocks are shown as compact notes, not raw JSON. */
function Text({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /```([\w-]*)\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  // biome-ignore lint/suspicious/noAssignInExpressions: regex iteration
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(<Paragraphs key={i++} text={text.slice(last, m.index)} />);
    const lang = m[1] ?? "";
    if (lang.startsWith("boros-")) {
      parts.push(
        <details key={i++} className="my-2 rounded-lg border border-line px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted">
            {lang === "boros-action"
              ? "Requested an action"
              : lang === "boros-report"
                ? "Card report"
                : "Review verdict"}
          </summary>
          <pre>{m[2]}</pre>
        </details>,
      );
    } else {
      parts.push(<pre key={i++}>{m[2]}</pre>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(<Paragraphs key={i++} text={text.slice(last)} />);
  return <div className="prose-chat">{parts}</div>;
}

function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n{2,}/)
        .filter((p) => p.trim())
        .map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static split of one message
          <p key={i} className="whitespace-pre-wrap">
            {p.trim()}
          </p>
        ))}
    </>
  );
}

function Bubble({ m }: { m: ChatMessage }) {
  if (m.role === "tool") return <p className="px-1 text-xs text-muted">{m.text.slice(0, 140)}</p>;
  if (m.role === "system") return <p className="rounded-lg bg-teal-soft px-3 py-2 text-sm">{m.text}</p>;
  const mine = m.role === "user";
  return (
    <div
      className={clsx(
        "max-w-[44rem] rounded-2xl px-4 py-3",
        mine ? "ml-auto bg-teal text-surface" : "bg-surface",
      )}
    >
      <Text text={m.text} />
    </div>
  );
}

/** A head's card action (answer a fang, cancel or update a card) runs only after the user confirms it here. */
function PendingActions({ project }: { project: string }) {
  const heart = useHeart();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = (heart.data?.pendingActions ?? []).filter(
    (a) => a.project === project && a.confirm === "tap",
  );
  if (pending.length === 0) return null;

  async function decide(id: string, verb: "approve" | "reject") {
    setBusy(id);
    setError(null);
    try {
      await api("POST", `/api/actions/${id}/${verb}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: ["state"] });
    }
  }

  return (
    <section className="mx-4 mb-2 flex flex-col gap-2" aria-label="Actions waiting for you">
      {error && <p className="text-sm text-danger">{error}</p>}
      {pending.map((a) => (
        <div key={a.id} className="rounded-xl border border-amber bg-surface px-3 py-2">
          <p className="whitespace-pre-wrap text-sm">{a.summary}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void decide(a.id, "approve")}
              className="rounded-lg bg-amber px-3 py-1 text-sm text-surface disabled:opacity-50"
            >
              Confirm
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void decide(a.id, "reject")}
              className="rounded-lg border border-line px-3 py-1 text-sm disabled:opacity-50"
            >
              Reject
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

function ModelSelector({ session }: { session: SessionInfo }) {
  const heart = useHeart();
  const qc = useQueryClient();
  const runtimes = Object.entries(heart.data?.settings.runtimes ?? {}).filter(
    ([id, r]) => (r.enabled && id !== "fake") || id === session.runtime,
  );
  const value = `${session.runtime}:${session.tier}`;
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted">Model</span>
      <select
        value={value}
        disabled={session.kind === "fang" || session.kind === "chew"}
        title={
          session.kind === "fang"
            ? "A running card switches model through a handoff: bask it, then resume."
            : undefined
        }
        onChange={async (e) => {
          const [runtime, tier] = e.target.value.split(":") as [RuntimeId, Tier];
          await api("POST", `/api/sessions/${session.id}/model`, { runtime, tier });
          await qc.invalidateQueries({ queryKey: ["head"] });
        }}
        className="rounded-lg border border-line bg-surface px-2 py-1"
      >
        {runtimes.flatMap(([id, r]) =>
          (["reasoning", "standard", "fast"] as const).map((tier) => (
            <option key={`${id}:${tier}`} value={`${id}:${tier}`}>
              {id} · {r.tiers[tier]}
            </option>
          )),
        )}
      </select>
    </label>
  );
}

export function Chat({
  session,
  project,
  commands,
}: {
  session: SessionInfo | undefined;
  project: string | null;
  commands: boolean;
}) {
  const messages = useMessages(session?.id);
  const heart = useHeart();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const confirm: string[] = heart.data?.settings.commands.confirm ?? [];

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the list grows
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.data?.length]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!session || !text.trim()) return;
    const value = text.trim();
    setText("");
    await api("POST", "/api/chat", { sessionId: session.id, text: value });
  }

  async function run(command: Command) {
    if (confirm.includes(command) && !window.confirm(`${command}: ${COMMAND_HELP[command]}?`)) return;
    setBusy(true);
    try {
      const r = await api<{ reply: string }>("POST", "/api/command", { project, command });
      setNotice(r.reply);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const available: Command[] = project
    ? ["bite", "eat", "rattle", "bask", "shed", "evolve", "strike", "milk"]
    : ["rattle", "hatch", "coil"];
  const ended = session?.state === "ended";

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2">
        <h1 className="truncate text-lg font-semibold">{session?.title ?? "BOROS"}</h1>
        {session && <span className="text-sm text-muted">${session.costUsd.toFixed(2)}</span>}
        <div className="ml-auto flex items-center gap-2">
          {session && session.state === "running" && (
            <button
              type="button"
              className="rounded-lg border border-line px-2 py-1 text-sm"
              onClick={() => void api("POST", `/api/sessions/${session.id}/interrupt`)}
            >
              Stop
            </button>
          )}
          {session && <ModelSelector session={session} />}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {(messages.data ?? []).length === 0 && (
            <p className="mt-12 text-center text-muted">
              {project
                ? "Tell BOROS what you want to build or change. It asks until nothing is open, then plans the cards."
                : "Ask about your projects, or start one with hatch or coil."}
            </p>
          )}
          {(messages.data ?? []).map((m) => (
            <Bubble key={m.id} m={m} />
          ))}
          {session?.state === "running" && <p className="text-sm text-muted">Working…</p>}
          <div ref={end} />
        </div>
      </div>

      {commands && project && <PendingActions project={project} />}
      {notice && (
        <button
          type="button"
          onClick={() => setNotice(null)}
          className="mx-4 mb-2 whitespace-pre-wrap rounded-lg bg-teal-soft px-3 py-2 text-left text-sm"
        >
          {notice}
        </button>
      )}
      {commands && (
        <div className="flex gap-2 overflow-x-auto px-4 pb-2" role="toolbar" aria-label="Commands">
          {available.map((c) => (
            <button
              key={c}
              type="button"
              disabled={busy}
              title={COMMAND_HELP[c]}
              onClick={() => void run(c)}
              className="shrink-0 rounded-full border border-line bg-surface px-4 py-1.5 text-sm hover:border-teal hover:text-teal disabled:opacity-50"
            >
              {c}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={send}
        className="flex gap-2 border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          disabled={!session || ended}
          placeholder={ended ? "This chat has ended. It is in the Trail." : "Message BOROS"}
          className="min-h-11 flex-1 resize-none rounded-xl border border-line bg-ground px-3 py-2.5"
          aria-label="Message"
        />
        <button
          type="submit"
          disabled={!session || ended || !text.trim()}
          className="rounded-xl bg-teal px-4 font-semibold text-surface disabled:opacity-40"
        >
          Send
        </button>
      </form>
    </div>
  );
}
