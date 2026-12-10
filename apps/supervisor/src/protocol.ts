import { z } from "zod";

/**
 * The wire protocol between the heart and the session supervisor: one JSON object per line. The heart sends
 * requests (each with an id the reply carries); the supervisor sends replies and the sessions' journalled output.
 * Event payloads are opaque here: the runtime produces them and the heart validates them.
 */

const SessionId = z.string().min(1).max(200);

/**
 * The protocol version a supervisor started from this code speaks. Bump it on any change to the messages below that an
 * older peer would not understand, and keep the client able to speak the versions from OLDEST_PROTOCOL up.
 */
export const PROTOCOL_VERSION = 1;
/** The oldest supervisor protocol this code's heart still speaks: a newer heart attaches to an older supervisor. */
export const OLDEST_PROTOCOL = 1;

const Version = z.number().int().positive();
const CallId = z.number().int().positive();

export const Request = z.discriminatedUnion("op", [
  /** The attach handshake: the heart says the newest protocol it speaks; the supervisor answers with its own. */
  z.object({ op: z.literal("hello"), id: z.number().int(), protocol: Version.optional() }),
  z.object({
    op: z.literal("start"),
    id: z.number().int(),
    sessionId: SessionId,
    runtime: z.string().min(1),
    options: z.unknown(),
  }),
  /** Receive a session's output again from the first entry not acknowledged yet, then as it comes. */
  z.object({ op: z.literal("attach"), id: z.number().int(), sessionId: SessionId }),
  z.object({ op: z.literal("send"), id: z.number().int(), sessionId: SessionId, text: z.string() }),
  z.object({ op: z.literal("interrupt"), id: z.number().int(), sessionId: SessionId }),
  /** End a session: its agent stops and its journal goes. */
  z.object({ op: z.literal("close"), id: z.number().int(), sessionId: SessionId }),
  /** Stop the supervisor and every session it runs: a release replaces it (ADR 0058). */
  z.object({ op: z.literal("shutdown"), id: z.number().int() }),
  /** The heart has stored every entry up to `seq`: the journal drops them. No reply. */
  z.object({ op: z.literal("ack"), sessionId: SessionId, seq: z.number().int().nonnegative() }),
  /** The heart's answer to a session's tool call (see the `tool_call` message). No reply. */
  z.object({ op: z.literal("tool_result"), sessionId: SessionId, callId: CallId, output: z.string() }),
]);
export type Request = z.infer<typeof Request>;

/** A session the supervisor holds; `ended` once its runtime's stream finished (its end may still be unread). */
export const HostedInfo = z.object({
  sessionId: SessionId,
  runtime: z.string(),
  ended: z.boolean(),
  /** The last entry the heart acknowledged. */
  acked: z.number().int().nonnegative(),
  /** The last entry journalled. */
  seq: z.number().int().nonnegative(),
});
export type HostedInfo = z.infer<typeof HostedInfo>;

export const Hello = z.object({
  pid: z.number().int(),
  version: z.string(),
  /** The protocol the supervisor speaks; the heart speaks it too when it can (see SupervisorClient.hello). */
  protocol: Version,
  sessions: z.array(HostedInfo),
});
export type Hello = z.infer<typeof Hello>;

export const Message = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("reply"),
    id: z.number().int(),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().optional(),
  }),
  /** One output event of a session, numbered from 1 per session. */
  z.object({
    type: z.literal("event"),
    sessionId: SessionId,
    seq: z.number().int().positive(),
    event: z.unknown(),
  }),
  /** The runtime's stream ended: no more events for the session. */
  z.object({ type: z.literal("end"), sessionId: SessionId, seq: z.number().int().positive() }),
  /**
   * A session calls one of the heart's tools (the inspector, ADR 0049), which run in the heart's process. The call
   * waits for a `tool_result`; a heart that attaches while it waits receives it again, so a restart loses none.
   */
  z.object({
    type: z.literal("tool_call"),
    sessionId: SessionId,
    callId: CallId,
    tool: z.string(),
    input: z.unknown(),
  }),
]);
export type Message = z.infer<typeof Message>;

/** A bidirectional line of messages: a Unix socket in production, an in-memory pair in tests. */
export interface Link<In, Out> {
  send(message: Out): void;
  onMessage(listener: (message: In) => void): void;
  /** Called once, whichever side closed it. */
  onClose(listener: () => void): void;
  close(): void;
}

/** Two linked ends that deliver asynchronously, like a socket: the supervisor's and the heart's. */
export function memoryLink(): { host: Link<Request, Message>; client: Link<Message, Request> } {
  type End<I, O> = Link<I, O> & { deliver(m: I): void; shut(): void };
  function end<I, O>(peer: () => End<O, I>): End<I, O> {
    const messages: Array<(m: I) => void> = [];
    const closes: Array<() => void> = [];
    let open = true;
    return {
      send: (m) => {
        if (!open) return;
        // A copy through JSON, as a socket would carry it: nothing is shared by reference.
        const copy = JSON.parse(JSON.stringify(m)) as O;
        queueMicrotask(() => peer().deliver(copy));
      },
      onMessage: (l) => {
        messages.push(l);
      },
      onClose: (l) => {
        closes.push(l);
      },
      close: () => {
        if (!open) return;
        open = false;
        queueMicrotask(() => peer().shut());
        for (const l of closes) l();
      },
      deliver: (m) => {
        if (open) for (const l of messages) l(m);
      },
      shut: () => {
        if (!open) return;
        open = false;
        for (const l of closes) l();
      },
    };
  }
  const host: End<Request, Message> = end(() => client);
  const client: End<Message, Request> = end(() => host);
  return { host, client };
}
