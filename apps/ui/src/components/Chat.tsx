import type { ChatMessage, Command, RuntimeId, SessionInfo, Tier } from "@boros/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useHeart, useMessages } from "../lib/hooks";
import {
  type Dictation,
  dictationField,
  getSpeechRecognition,
  type MessageField,
  startDictation,
} from "../lib/speech";
import { PendingActionItem } from "./PendingAction";

const COMMAND_HELP: Record<Command, string> = {
  bite: "Run the next ready card",
  eat: "Run as many cards as the appetite allows",
  rattle: "Status of this project",
  bask: "Pause after the current card",
  shed: "Release a version",
  evolve: "Update the prey items this project uses",
  strike: "Bring an implementation from another repository",
  milk: "Turn an implementation into a prey recipe",
  hatch: "Start a new project",
  coil: "Adopt an existing repository",
};

/** Renders text with fenced blocks; boros protocol blocks are shown as compact notes, not raw JSON. */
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
        <details key={i++} className="my-2 rounded-lg border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted hover:text-hover transition-colors">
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
  if (m.role === "system") return <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm">{m.text}</p>;
  const mine = m.role === "user";
  return (
    <div
      className={clsx(
        "max-w-[44rem] rounded-2xl px-4 py-3",
        mine ? "ml-auto bg-accent text-on-accent" : "bg-surface",
      )}
    >
      <Text text={m.text} />
    </div>
  );
}

/** What waits for the user in this project: the head's card actions (a tap) and fangs' write requests. */
function PendingActions({ project }: { project: string }) {
  const heart = useHeart();
  const pending = (heart.data?.pendingActions ?? []).filter((a) => a.project === project);
  if (pending.length === 0) return null;
  return (
    <section
      className="mx-4 mb-2 flex max-h-[50vh] flex-col gap-2 overflow-y-auto"
      aria-label="Waiting for you"
    >
      {pending.map((a) => (
        <PendingActionItem key={a.id} action={a} />
      ))}
    </section>
  );
}

/**
 * Rescue (ADR 0014): from the project's chat, start an agent that fixes what cards cannot (Face ID); in its own
 * tab, ship it through review and CI (Face ID) or close it.
 */
function RescueControls({ session, project }: { session: SessionInfo | undefined; project: string }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const rescue = session?.kind === "rescue";

  async function call(fn: () => Promise<string | null>) {
    setBusy(true);
    setNotice(null);
    try {
      setNotice(await fn());
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const start = () =>
    call(async () => {
      const goal = window.prompt("Rescue: what is broken, or what must be fixed now?");
      if (!goal?.trim()) return null;
      const r = await api<{ sessionId: string }>("POST", `/api/projects/${project}/rescue`, {
        goal: goal.trim(),
      });
      await navigate({ to: "/p/$project/fang/$session", params: { project, session: r.sessionId } });
      return null;
    });
  const ship = () =>
    call(async () => {
      const r = await api<{ outcome: string }>("POST", `/api/projects/${project}/rescue/ship`);
      return (
        {
          merged: "Merged. boros updates itself once nothing is running.",
          changes_requested:
            "The review asked for changes; the agent is fixing them. Ship again when it is done.",
          ci_failed: "CI failed; the agent is looking into it. Ship again when it is done.",
          conflict:
            "The branch conflicts with the default branch; the agent is resolving it. Ship again when it is done.",
        }[r.outcome] ?? r.outcome
      );
    });
  const close = () =>
    call(async () => {
      if (!window.confirm("Close this rescue without shipping? Its work stays on its branch.")) return null;
      await api("POST", `/api/projects/${project}/rescue/abort`);
      return "Closed. Its work stays on its branch.";
    });

  const button = "rounded-lg border border-border px-2 py-1 text-sm disabled:opacity-50";
  return (
    <>
      {rescue && session.state !== "ended" ? (
        <>
          <button
            type="button"
            disabled={busy || session.state === "running"}
            onClick={() => void ship()}
            className="rounded-lg bg-warning px-2 py-1 text-sm text-on-warning disabled:opacity-50 hover:bg-accent-hover transition-colors"
            title="Pull request, review, CI, merge (Face ID)"
          >
            {busy ? "…" : "Ship"}
          </button>
          <button type="button" disabled={busy} onClick={() => void close()} className={button}>
            Close
          </button>
        </>
      ) : !rescue ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void start()}
          className={button}
          title="An agent you talk to directly, for what cards cannot fix (Face ID)"
        >
          Rescue
        </button>
      ) : null}
      {notice && (
        <button
          type="button"
          onClick={() => setNotice(null)}
          className="max-w-xs truncate rounded-lg bg-accent-soft px-2 py-1 text-left text-sm hover:text-hover transition-colors"
          title={notice}
        >
          {notice}
        </button>
      )}
    </>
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
        className="rounded-lg border border-border bg-input px-2 py-1"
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

/** Toggles dictation into the message field; renders nothing in a browser without speech recognition. */
function MicButton({
  disabled,
  field,
  onError,
}: {
  disabled: boolean;
  field: MessageField;
  onError: (reason: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const dictation = useRef<Dictation | null>(null);
  const Recognition = getSpeechRecognition(window);

  useEffect(() => () => dictation.current?.cancel(), []);
  useEffect(() => {
    if (!disabled) return;
    dictation.current?.cancel();
    setListening(false);
  }, [disabled]);

  if (!Recognition) return null;

  function toggle(Constructor: NonNullable<typeof Recognition>) {
    if (listening) {
      dictation.current?.stop();
      return;
    }
    // Set first: a failure to start calls onEnd synchronously.
    setListening(true);
    dictation.current = startDictation(Constructor, {
      language: navigator.language,
      ...dictationField(field),
      onError,
      onEnd: () => setListening(false),
    });
  }

  const label = listening ? "Stop listening" : "Voice input";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => toggle(Recognition)}
      aria-label={label}
      aria-pressed={listening}
      title={label}
      className={clsx(
        "flex min-w-11 items-center justify-center rounded-xl border disabled:opacity-40 transition-colors",
        listening
          ? "mic-listening border-danger bg-danger text-on-danger"
          : "border-border bg-input enabled:hover:text-hover enabled:hover:border-hover",
      )}
    >
      <svg
        viewBox="0 0 24 24"
        className="h-5 w-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    </button>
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
  // Dictation reads the field between renders, so the latest value is also kept in a ref.
  const latestText = useRef(text);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const confirm: string[] = heart.data?.settings.commands.confirm ?? [];

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the list grows
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.data?.length]);

  function updateText(value: string) {
    latestText.current = value;
    setText(value);
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!session || !text.trim()) return;
    const value = text.trim();
    updateText("");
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
      <div className="flex items-center gap-3 border-b border-border px-4 py-2">
        <h1 className="truncate text-lg font-semibold">
          {!session || session.kind === "head" || session.kind === "global" ? "Boros Head" : session.title}
        </h1>
        {session && <span className="text-sm text-muted">${session.costUsd.toFixed(2)}</span>}
        <div className="ml-auto flex items-center gap-2">
          {session && session.state === "running" && (
            <button
              type="button"
              className="rounded-lg border border-border px-2 py-1 text-sm hover:text-hover hover:border-hover transition-colors"
              onClick={() => void api("POST", `/api/sessions/${session.id}/interrupt`)}
            >
              Stop
            </button>
          )}
          {project && (commands || session?.kind === "rescue") && (
            <RescueControls session={session} project={project} />
          )}
          {session && session.kind !== "rescue" && <ModelSelector session={session} />}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {(messages.data ?? []).length === 0 && (
            <p className="mt-12 text-center text-muted">
              {project
                ? "Tell boros what you want to build or change. It asks until nothing is open, then plans the cards."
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
          className="mx-4 mb-2 whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-left text-sm hover:text-hover transition-colors"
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
              className="shrink-0 rounded-full border border-border bg-surface px-4 py-1.5 text-sm disabled:opacity-50 hover:text-hover hover:border-hover transition-colors"
            >
              {c}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={send}
        className="flex gap-2 border-t border-border bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <textarea
          value={text}
          onChange={(e) => updateText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          disabled={!session || ended}
          placeholder={ended ? "This chat has ended. It is in the Trail." : "Message Boros Head"}
          className="min-h-11 flex-1 resize-none rounded-xl border border-border bg-input px-3 py-2.5"
          aria-label="Message"
        />
        <MicButton
          key={session?.id}
          disabled={!session || ended}
          field={{ read: () => latestText.current, write: updateText }}
          onError={setNotice}
        />
        <button
          type="submit"
          disabled={!session || ended || !text.trim()}
          className="rounded-xl bg-accent px-4 font-semibold text-on-accent disabled:opacity-40 hover:bg-accent-hover transition-colors"
        >
          Send
        </button>
      </form>
    </div>
  );
}
