import { Hello, type Link, Message, OLDEST_PROTOCOL, PROTOCOL_VERSION, type Request } from "./protocol";

/** What a remote session yields: its runtime's events, a failure of the supervisor to run a request, its end. */
export type RemoteItem =
  | { kind: "event"; seq: number; event: unknown }
  | { kind: "failed"; message: string }
  | { kind: "end"; seq: number };

/** A session running in the supervisor, as the heart drives it. */
export interface RemoteSession {
  readonly sessionId: string;
  /** Each item is acknowledged when the next one is asked for: the heart has stored it by then. */
  readonly items: AsyncIterable<RemoteItem>;
  send(text: string): void;
  interrupt(): Promise<void>;
  /** End the session in the supervisor. */
  close(): void;
}

/** Answers a session's call of one of the heart's tools (the inspector, ADR 0049). */
export type ToolHandler = (tool: string, input: unknown) => Promise<string>;

type RequestBody = Request extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

class Queue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: Array<(r: IteratorResult<T>) => void> = [];
  private closed = false;
  /** The item handed out last: asking for the next one means it was handled. */
  private handed: T | null = null;

  constructor(private readonly onHandled: (item: T) => void) {}

  push(item: T): void {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.handed !== null) this.onHandled(this.handed);
        this.handed = null;
        const item = this.items.shift();
        if (item !== undefined) {
          this.handed = item;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) =>
          this.waiters.push((r) => {
            if (!r.done) this.handed = r.value;
            resolve(r);
          }),
        );
      },
    };
  }
}

/**
 * The heart's connection to the session supervisor. When the link breaks without the heart closing it (the
 * supervisor crashed or was killed), every listener of `onLost` is told before the sessions' streams close.
 */
export class SupervisorClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private streams = new Map<string, Queue<RemoteItem>>();
  private tools = new Map<string, ToolHandler>();
  private lostListeners: Array<(sessionIds: string[]) => void> = [];
  private closing = false;
  private broken = false;
  private speaking: number | null = null;
  /** The heart asked the supervisor to shut down: its link closing is no loss. */
  private shuttingDown = false;

  constructor(
    private readonly link: Link<Message, Request>,
    /** The protocol versions this heart speaks; tests set a newer range. Default: OLDEST_PROTOCOL to PROTOCOL_VERSION. */
    private readonly protocols: { oldest: number; newest: number } = {
      oldest: OLDEST_PROTOCOL,
      newest: PROTOCOL_VERSION,
    },
  ) {
    link.onMessage((raw) => this.receive(raw));
    link.onClose(() => this.closed());
  }

  /** Whether the link to the supervisor is gone. */
  get isClosed(): boolean {
    return this.closing || this.broken;
  }

  /** Called once if the supervisor goes away, with the sessions that were attached. */
  onLost(listener: (sessionIds: string[]) => void): void {
    this.lostListeners.push(listener);
  }

  /** The protocol version agreed at the last hello, or null before it. */
  get protocol(): number | null {
    return this.speaking;
  }

  /**
   * The attach handshake. The heart speaks the supervisor's protocol whenever it is one it knows, so a heart updated
   * ahead of the supervisor keeps working with it; a supervisor it cannot speak to is refused here, before any session.
   */
  async hello(): Promise<Hello> {
    const hello = Hello.parse(await this.request({ op: "hello", protocol: this.protocols.newest }));
    const { oldest, newest } = this.protocols;
    if (hello.protocol < oldest || hello.protocol > newest)
      throw new Error(
        `the session supervisor speaks protocol ${hello.protocol}; this heart speaks ${oldest === newest ? oldest : `${oldest} to ${newest}`}`,
      );
    this.speaking = hello.protocol;
    return hello;
  }

  /** Stop the supervisor and every session it runs (a release replaces it). */
  async shutdown(): Promise<void> {
    const reply = this.request({ op: "shutdown" });
    this.shuttingDown = true;
    try {
      // The supervisor may close the link before its reply arrives: it stopped all the same.
      await reply.catch((e: unknown) => {
        if (!this.broken) throw e;
      });
    } finally {
      this.close();
    }
  }

  /** Start a session; failures arrive on its items. `tools` answers the session's calls of the heart's tools. */
  start(sessionId: string, runtime: string, options: unknown, tools?: ToolHandler): RemoteSession {
    const session = this.session(sessionId, tools);
    this.fire(sessionId, { op: "start", sessionId, runtime, options });
    return session;
  }

  /** Receive a running session's output again: first what the heart has not acknowledged, then as it comes. */
  attach(sessionId: string, tools?: ToolHandler): RemoteSession {
    const session = this.session(sessionId, tools);
    this.fire(sessionId, { op: "attach", sessionId });
    return session;
  }

  /** End a session the heart no longer has (it ended while the heart was away). */
  async closeSession(sessionId: string): Promise<void> {
    await this.request({ op: "close", sessionId });
  }

  /** Disconnect without stopping any session: they keep running for the next heart. */
  close(): void {
    this.closing = true;
    this.link.close();
  }

  private session(sessionId: string, tools: ToolHandler | undefined): RemoteSession {
    const queue = new Queue<RemoteItem>((item) => {
      if (item.kind !== "failed" && !this.isClosed) this.link.send({ op: "ack", sessionId, seq: item.seq });
    });
    this.streams.get(sessionId)?.close();
    this.streams.set(sessionId, queue);
    if (tools) this.tools.set(sessionId, tools);
    else this.tools.delete(sessionId);
    return {
      sessionId,
      items: queue,
      send: (text) => this.fire(sessionId, { op: "send", sessionId, text }),
      interrupt: async () => {
        await this.request({ op: "interrupt", sessionId });
      },
      close: () => {
        if (this.streams.get(sessionId) === queue) {
          this.streams.delete(sessionId);
          this.tools.delete(sessionId);
        }
        queue.close();
        if (!this.isClosed) this.fire(null, { op: "close", sessionId });
      },
    };
  }

  /** A request whose failure belongs to a session's stream (or is ignored when `sessionId` is null). */
  private fire(sessionId: string | null, body: RequestBody): void {
    this.request(body).catch((e: unknown) => {
      if (sessionId === null) return;
      this.streams
        .get(sessionId)
        ?.push({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    });
  }

  private request(body: RequestBody): Promise<unknown> {
    if (this.isClosed) return Promise.reject(new Error("the session supervisor is not connected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.link.send({ ...body, id } as Request);
    });
  }

  private receive(raw: unknown): void {
    const parsed = Message.safeParse(raw);
    if (!parsed.success) return;
    const m = parsed.data;
    if (m.type === "reply") {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(m.error ?? "the supervisor refused the request"));
      return;
    }
    if (m.type === "tool_call") {
      void this.answer(m.sessionId, m.callId, m.tool, m.input);
      return;
    }
    const stream = this.streams.get(m.sessionId);
    if (!stream) return;
    if (m.type === "event") stream.push({ kind: "event", seq: m.seq, event: m.event });
    else {
      stream.push({ kind: "end", seq: m.seq });
      stream.close();
      this.streams.delete(m.sessionId);
      this.tools.delete(m.sessionId);
    }
  }

  /** Run a session's tool call here and send the answer; a failure is the answer, so the agent is told. */
  private async answer(sessionId: string, callId: number, tool: string, input: unknown): Promise<void> {
    const handler = this.tools.get(sessionId);
    let output: string;
    try {
      output = handler ? await handler(tool, input) : `${tool} is not available to this session.`;
    } catch (e) {
      output = `${tool} failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (!this.isClosed) this.link.send({ op: "tool_result", sessionId, callId, output });
  }

  private closed(): void {
    const lost = !this.closing && !this.shuttingDown;
    this.broken = true;
    const error = new Error("the session supervisor disconnected");
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    const ids = [...this.streams.keys()];
    if (lost) for (const l of this.lostListeners) l(ids);
    for (const s of this.streams.values()) s.close();
    this.streams.clear();
    this.tools.clear();
  }
}
