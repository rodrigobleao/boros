import {
  type Command,
  commandLine,
  RunCommandAction,
  type RuntimeId,
  type SessionInfo,
  type Tier,
} from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import {
  type FormEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { api } from "../lib/api";
import { autogrow } from "../lib/autogrow";
import { introCardId } from "../lib/card-intro";
import { ChatDrafts } from "../lib/chat-draft";
import { groupChat } from "../lib/chat-groups";
import { CHAT_MODE_HELP, chatModeOf, hasChatMode, otherMode, switchChatMode } from "../lib/chat-mode";
import { ChatQueue } from "../lib/chat-queue";
import { awaitingReply } from "../lib/chat-view";
import { chatTitle, pendingFor } from "../lib/chats";
import {
  activeOption,
  type Composer,
  disarm,
  isArmable,
  keyDown,
  outgoing,
  pick,
  prefill,
  settle,
  toggle,
  type,
} from "../lib/composer-command";
import { LiveContext, type PendingAction, unread, useCards, useHeart, useMessages } from "../lib/hooks";
import { HEAD_UNAVAILABLE, ideaOutbox, saveIdeaAction, withFailedSends } from "../lib/idea-outbox";
import { startRescue } from "../lib/rescue";
import { goalLine, pinnedFor, takeWatches, watchesQuery, watchHeading } from "../lib/watches";
import { StartAnalysis, useReviewUpdates } from "./AnalysisReport";
import { CardIntro } from "./CardIntro";
import { CardLinks } from "./CardLink";
import { CommandChip, optionId, SlashMenu } from "./chat/ComposerCommand";
import { CopyStatus } from "./chat/CopyButton";
import { HeartLines, LocalMessage, QueuedMessages, StoredMessage, TypingBubble } from "./chat/Messages";
import { ToolGroup } from "./chat/ToolGroup";
import { useChatTimeline } from "./chat/useChatTimeline";
import { useStickyScroll } from "./chat/useStickyScroll";
import { SaveIdeaButton } from "./IdeasColumn";
import { MicButton } from "./MicButton";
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

// What the open chat sends with: set on each render, so a queued message goes through that chat's outbox.
const sender: { current: ((sessionId: string, text: string) => void) | null } = { current: null };

/** Messages written while the head works; outside the chat component, so they survive looking at another tab. */
const chatQueue = new ChatQueue({
  send: (sessionId, text) => sender.current?.(sessionId, text),
  interrupt: async (sessionId) => {
    await api("POST", `/api/sessions/${sessionId}/interrupt`);
  },
});

// The failed sends whose text is back in a composer, so each returns once.
const takenBack = new Set<string>();

// Outside the chat component, so what was typed is still there after looking at another tab.
const drafts = new ChatDrafts();

/** A chat's composer, kept per chat until it is sent. */
function useComposer(chat: string | undefined): [Composer, (change: (c: Composer) => Composer) => void] {
  const read = () => drafts.get(chat);
  const composer = useSyncExternalStore(drafts.subscribe, read, read);
  const update = useCallback((change: (c: Composer) => Composer) => drafts.update(chat, change), [chat]);
  return [composer, update];
}

/** A command the head offers instead of running: nothing starts until the user taps Run. */
function RunOffer({ id, command }: { id: string; command: RunCommandAction }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(verb: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      await api("POST", `/api/actions/${id}/${verb}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["state"] });
    }
  }

  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2">
      {error && (
        <p role="alert" className="mb-1 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("approve")}
          className="rounded-lg bg-accent px-3 py-1 text-sm text-on-accent disabled:opacity-50 hover:bg-accent-hover transition-colors"
        >
          {busy ? "…" : `Run ${commandLine(command)}`}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("reject")}
          className="rounded-lg border border-border px-3 py-1 text-sm disabled:opacity-50 hover:text-hover hover:border-hover transition-colors"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

function PendingItem({ action }: { action: PendingAction }) {
  const offer = RunCommandAction.safeParse(action.action);
  return offer.success ? (
    <RunOffer id={action.id} command={offer.data} />
  ) : (
    <PendingActionItem action={action} />
  );
}

/** What waits for the user in this chat: what its own head asked, or the fang's write or widening request. */
function PendingActions({ session }: { session: SessionInfo }) {
  const heart = useHeart();
  const pending = pendingFor(heart.data?.pendingActions ?? [], session);
  if (pending.length === 0) return null;
  return (
    <section
      className="mx-4 mb-2 flex max-h-[50vh] flex-col gap-2 overflow-y-auto"
      aria-label="Waiting for you"
    >
      {pending.map((a) => (
        <PendingItem key={a.id} action={a} />
      ))}
    </section>
  );
}

/**
 * Goals and watches pinned above the messages while they wait (card 797): a goal's cards in run order, each with
 * its state and why it waits. The list is asked from the heart when the chat opens and again when the connection
 * comes back, and follows the heart's events in between; the heart also sends a list that just emptied for a while
 * after, which corrects a chat that began listening a moment too late. A chat still reading its messages for the
 * first time reads them again when a list or a line of its own arrives, so the line an entry ended with is there
 * when its pin leaves.
 */
export function PinnedWatches({ project, sessionId }: { project: string; sessionId: string | undefined }) {
  const live = useContext(LiveContext);
  const qc = useQueryClient();
  useEffect(
    () => live?.on((msg) => void takeWatches(qc, msg, project, sessionId)),
    [live, qc, project, sessionId],
  );
  const pinned = pinnedFor(useQuery(watchesQuery(project)).data ?? [], sessionId);
  if (pinned.length === 0) return null;
  return (
    <section className="mx-4 mb-2 flex flex-col gap-2" aria-label="Goals and watches">
      {pinned.map((w) => (
        <div key={w.id} className="rounded border border-border bg-surface px-3 py-2 text-sm">
          <p className="font-medium">{watchHeading(w)}</p>
          {w.kind === "goal" && (
            <ul className="mt-1 flex flex-col gap-0.5 text-muted">
              {w.items.map((item) => (
                <li key={item.card}>{goalLine(item)}</li>
              ))}
            </ul>
          )}
        </div>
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
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const rescue = session?.kind === "rescue";

  async function call(fn: () => Promise<string | null>) {
    setBusy(true);
    setNotice(null);
    try {
      const text = await fn();
      setNotice(text ? { text, error: false } : null);
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  }

  const start = async () => {
    setBusy(true);
    setNotice(null);
    const r = await startRescue(project, {
      ask: () => window.prompt("Rescue: what is broken, or what must be fixed now?"),
      request: (method, path, body) => api(method, path, body),
      openSession: async (id) => {
        await navigate({ to: "/p/$project/fang/$session", params: { project, session: id } });
      },
    });
    if (r.kind === "failed") setNotice({ text: r.notice, error: true });
    setBusy(false);
  };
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
          role={notice.error ? "alert" : undefined}
          onClick={() => setNotice(null)}
          className={clsx(
            "max-w-md rounded-lg px-2 py-1 text-left text-sm transition-colors",
            notice.error ? "bg-danger-soft text-danger" : "max-w-xs truncate bg-accent-soft hover:text-hover",
          )}
          title={notice.error ? "Tap to dismiss" : notice.text}
        >
          {notice.text}
        </button>
      )}
    </>
  );
}

/** Who answers this head chat's questions: the user (manual) or the judge (autonomous). */
function ChatModeSwitch({ session, onNotice }: { session: SessionInfo; onNotice: (text: string) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const mode = chatModeOf(session);
  const next = otherMode(mode);
  return (
    <button
      type="button"
      disabled={busy || session.state === "ended"}
      aria-pressed={mode === "autonomous"}
      title={`${CHAT_MODE_HELP[mode]} Tap to switch: ${CHAT_MODE_HELP[next]}`}
      onClick={async () => {
        setBusy(true);
        const r = await switchChatMode(session.id, next, (method, path, body) => api(method, path, body));
        setBusy(false);
        if (r.kind === "failed") onNotice(r.notice);
        await qc.invalidateQueries({ queryKey: ["head"] });
        await qc.invalidateQueries({ queryKey: ["sessions"] });
      }}
      className={clsx(
        "rounded-lg border px-2 py-1 text-sm capitalize disabled:opacity-50 transition-colors",
        mode === "autonomous"
          ? "border-accent bg-accent-soft hover:text-hover"
          : "border-border hover:text-hover hover:border-hover",
      )}
    >
      {mode}
    </button>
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
        disabled={
          session.kind === "fang" || session.kind === "chew" || (session.chat?.archivedAt ?? null) !== null
        }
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

interface ChatProps {
  session: SessionInfo | undefined;
  project: string | null;
  commands: boolean;
  /** Text to open the composer with, focused, once the chat can be written to. */
  starter?: string;
  /** The starter is in the composer. */
  onStarted?: () => void;
}

/** A chat, where the ids of the project's cards open them over it. */
export function Chat(props: ChatProps) {
  return (
    <CardLinks project={props.project}>
      <ChatView {...props} />
    </CardLinks>
  );
}

function ChatView({ session, project, commands, starter, onStarted }: ChatProps) {
  const messages = useMessages(session?.id);
  useReviewUpdates(session?.id);
  const heart = useHeart();
  const [composer, setComposer] = useComposer(session?.id);
  const menuId = useId();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dictating, setDictating] = useState(false);
  const [ideaNote, setIdeaNote] = useState("");
  // The head did not take the last message: the composer offers to keep it as an idea.
  const [unsent, setUnsent] = useState(false);
  const confirm: string[] = heart.data?.settings.commands.confirm ?? [];

  const chat = useChatTimeline(session?.id, messages.data);
  sender.current = (id, text) => {
    if (id === session?.id) chat.send(text);
  };
  const readQueue = () => chatQueue.of(session?.id);
  const queued = useSyncExternalStore(chatQueue.subscribe, readQueue, readQueue);
  const working = session?.state === "running";
  // The head's turn ended: what the user wrote meanwhile goes out.
  useEffect(() => {
    if (session && !working && queued.length > 0) chatQueue.flush(session.id);
  }, [session, working, queued]);
  const typing = awaitingReply(session?.state, chat.items);
  const cardId = project ? introCardId(session) : null;
  // The card sits above the messages: the chat opens at its end only once both are there.
  const cards = useCards(project ?? "");
  const scroll = useStickyScroll({
    chat: session?.id,
    loaded: messages.data !== undefined && !(cardId && cards.isPending),
    items: chat.items,
    typing,
  });

  // The chat on screen is read as messages arrive.
  const sessionId = session?.id;
  useEffect(() => {
    unread.open(sessionId ?? null);
    return () => unread.open(null);
  }, [sessionId]);

  // A chat left with the slash menu open comes back with it closed.
  useEffect(() => () => setComposer((c) => (c.menu === null ? c : { ...c, menu: null })), [setComposer]);

  const onQueueError = (e: unknown) => setNotice(e instanceof Error ? e.message : String(e));

  const confirmed = (command: Command) =>
    !confirm.includes(command) || window.confirm(`${command}: ${COMMAND_HELP[command]}?`);

  /** Run a command in the heart and show its reply; false when it failed. */
  async function request(command: Command, arg?: string) {
    setBusy(true);
    try {
      const r = await api<{ reply: string }>("POST", "/api/command", { project, command, arg });
      setNotice(r.reply);
      return true;
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function run(command: Command) {
    if (confirmed(command)) await request(command);
  }

  // A head chat survives a heart restart (its next message reseeds it): only archiving ends it.
  const ended = session?.chat ? session.chat.archivedAt !== null : session?.state === "ended";
  const out = outgoing(composer);
  // Bite goes to the heart, not into the chat, so an archived chat can still run it.
  const sendable =
    !dictating && out !== null && (out.kind === "bite" ? !busy : session !== undefined && !ended);
  const option = activeOption(composer);

  const input = useRef<HTMLTextAreaElement>(null);
  // Grows with the text up to three lines; an emptied composer (after a send) measures one line again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is what changes the height
  useEffect(() => {
    if (input.current) autogrow(input.current);
  }, [composer.text]);
  const writable = session !== undefined && !ended;
  // In a project, a message the head did not take is no error in the chat: its text returns to the composer, which
  // offers to keep it as an idea (it can also be sent again).
  const failedSends = project
    ? chat.items.flatMap((i) =>
        i.kind === "local" && i.entry.state.status === "failed"
          ? [{ key: i.entry.key, text: i.entry.text }]
          : [],
      )
    : [];
  const shown = project
    ? chat.items.filter((i) => !(i.kind === "local" && i.entry.state.status === "failed"))
    : chat.items;
  const failedKeys = failedSends.map((f) => f.key).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the failed sends are known by their keys
  useEffect(() => {
    const fresh = failedSends.filter((f) => !takenBack.has(f.key));
    if (fresh.length === 0) return;
    for (const f of fresh) takenBack.add(f.key);
    setComposer((c) => ({ ...c, text: withFailedSends(c.text, fresh) }));
    setUnsent(true);
    setIdeaNote(HEAD_UNAVAILABLE);
  }, [failedKeys, setComposer]);
  useEffect(() => {
    if (!starter || !writable) return;
    setComposer((c) => prefill(c, starter));
    input.current?.focus();
    onStarted?.();
  }, [starter, writable, onStarted, setComposer]);

  /** Keeps the typed text as an idea (on this device first, so also offline); the draft goes once it is kept. */
  function saveAsIdea() {
    const sent = composer;
    saveIdeaAction({
      outbox: ideaOutbox(),
      project: project ?? undefined,
      text: sent.text,
      onSaved: (note) => {
        setComposer((c) => ({ ...c, text: c.text === sent.text ? "" : c.text, menu: null }));
        setUnsent(false);
        setIdeaNote(note);
      },
      onFailed: setIdeaNote,
    });
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!sendable) return;
    if (composer.armed && !confirmed(composer.armed)) return;
    const sent = composer;
    setUnsent(false);
    setIdeaNote("");
    if (out.kind === "message") {
      if (session) chatQueue.submit(session.id, out.text, working);
      setComposer((c) => settle(c, sent));
    } else if (await request("bite", out.arg)) {
      // A failed bite stays in the composer, to be sent again.
      setComposer((c) => settle(c, sent));
    }
  }

  const available: Command[] = project
    ? ["bite", "eat", "rattle", "bask", "shed", "evolve", "strike", "milk"]
    : ["rattle", "hatch", "coil"];

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-border px-4 py-2">
        <h1 className="truncate text-lg font-semibold">{session ? chatTitle(session) : "Boros Head"}</h1>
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
          {project && commands && <StartAnalysis project={project} onNotice={setNotice} />}
          {project && (commands || session?.kind === "rescue") && (
            <RescueControls session={session} project={project} />
          )}
          {session && hasChatMode(session) && <ChatModeSwitch session={session} onNotice={setNotice} />}
          {session && session.kind !== "rescue" && <ModelSelector session={session} />}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          key={session?.id}
          ref={scroll.box}
          onScroll={scroll.onScroll}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        >
          <div ref={scroll.content} className="mx-auto flex max-w-3xl flex-col gap-3">
            {project && cardId && <CardIntro project={project} cardId={cardId} />}
            <div role="log" aria-label="Messages" className="flex flex-col gap-3">
              {shown.length === 0 && (
                <p className="mt-12 text-center text-muted">
                  {project
                    ? "Tell boros what you want to build or change. It asks until nothing is open, then plans the cards."
                    : "Ask about your projects, or start one with hatch or coil."}
                </p>
              )}
              {groupChat(shown).map((row) => {
                if (row.kind === "tools") return <ToolGroup key={row.key} calls={row.calls} />;
                if (row.kind === "heart") return <HeartLines key={row.key} lines={row.lines} />;
                const { item } = row;
                return item.kind === "stored" ? (
                  <StoredMessage key={row.key} message={item.message} ended={ended} />
                ) : (
                  <LocalMessage
                    key={row.key}
                    entry={item.entry}
                    onResend={() => chat.resend(item.entry.key)}
                  />
                );
              })}
              {typing && <TypingBubble />}
              {session && (
                <QueuedMessages
                  queued={queued}
                  onSendNow={() => void chatQueue.interruptAndFlush(session.id).catch(onQueueError)}
                  onRemove={(id) => chatQueue.remove(session.id, id)}
                />
              )}
            </div>
          </div>
        </div>
        {/* At the foot of the list, so it stays above the composer and, with it, the on-screen keyboard. */}
        {scroll.jump && (
          <button
            type="button"
            // Keeps the focus, and the phone's keyboard, where they are.
            onMouseDown={(e) => e.preventDefault()}
            onClick={scroll.jumpToEnd}
            className="absolute bottom-2 left-1/2 min-h-8 -translate-x-1/2 whitespace-nowrap rounded-full bg-accent px-4 text-sm text-on-accent shadow-lg hover:bg-accent-hover transition-colors"
          >
            {scroll.jump}
          </button>
        )}
        <CopyStatus />
      </div>

      {session && project && <PinnedWatches project={project} sessionId={session.id} />}
      {session && project && <PendingActions session={session} />}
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
              aria-pressed={isArmable(c) ? composer.armed === c : undefined}
              onClick={() => {
                if (isArmable(c)) setComposer((s) => toggle(s, c));
                else void run(c);
              }}
              className={clsx(
                "shrink-0 rounded-full border px-4 py-1.5 text-sm disabled:opacity-50 hover:text-hover hover:border-hover transition-colors",
                composer.armed === c ? "border-accent bg-accent-soft" : "border-border bg-surface",
              )}
            >
              {c}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => void send(e)}
        className="flex flex-col gap-2 border-t border-border bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        {option && (
          <SlashMenu
            id={menuId}
            active={option}
            help={COMMAND_HELP}
            onPick={(c) => setComposer((s) => pick(s, c))}
          />
        )}
        {composer.armed && <CommandChip command={composer.armed} onRemove={() => setComposer(disarm)} />}
        <div className="flex gap-2">
          <textarea
            ref={input}
            value={composer.text}
            onChange={(e) => {
              const text = e.target.value;
              setIdeaNote("");
              // Only a project chat has commands to offer.
              setComposer((c) => (commands && project ? type(c, text) : { ...c, text }));
            }}
            onKeyDown={(e) => {
              const { key, shiftKey, repeat } = e;
              const r = keyDown(composer, { key, shiftKey, repeat, isComposing: e.nativeEvent.isComposing });
              if (!r.handled) return;
              e.preventDefault();
              if (r.send) void send();
              else setComposer(() => r.state);
            }}
            rows={1}
            readOnly={dictating}
            // Without a head to write to, a project's composer still takes text to save as an idea.
            disabled={(!session || ended) && !project}
            placeholder={
              ended
                ? session?.chat
                  ? "This chat is archived. It is in History."
                  : "This chat has ended. It is in the Trail."
                : "Message Boros Head"
            }
            className="min-h-11 flex-1 resize-none rounded-xl border border-border bg-input px-3 py-2.5"
            aria-label="Message"
            aria-controls={option ? menuId : undefined}
            aria-activedescendant={option ? optionId(menuId, option) : undefined}
          />
          <MicButton
            key={session?.id}
            disabled={!session || ended}
            value={composer.text}
            onChange={(text) => setComposer((c) => ({ ...c, text, menu: null }))}
            onNotice={setNotice}
            onRecording={setDictating}
          />
          <button
            type="submit"
            disabled={!sendable}
            className="rounded-xl bg-accent px-4 font-semibold text-on-accent disabled:opacity-40 hover:bg-accent-hover transition-colors"
          >
            {composer.armed ? `Send ${composer.armed}` : "Send"}
          </button>
          {project && <SaveIdeaButton text={composer.text} onSave={() => saveAsIdea()} />}
        </div>
        {project && (unsent || !writable) && composer.text.trim() !== "" && (
          <p className="text-sm text-muted">{HEAD_UNAVAILABLE}</p>
        )}
        <p role="status" className="sr-only">
          {ideaNote}
        </p>
      </form>
    </div>
  );
}
