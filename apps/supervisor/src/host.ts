import { type HostedInfo, type Link, type Message, PROTOCOL_VERSION, Request } from "./protocol";

/** An agent session as a runtime runs it. Its events are opaque to the supervisor. */
export interface HostedAgent {
  send(text: string): void;
  interrupt(): Promise<void>;
  close(): void;
  events: AsyncIterable<unknown>;
}

/** The heart's tools a session may call: they run in the heart's process, whichever heart is attached. */
export interface HeartTools {
  /** Waits for an attached heart's answer; a heart restart in between only delays it. */
  call(tool: string, input: unknown): Promise<string>;
}

/** A runtime the supervisor can start sessions on (Claude, Codex, a fake in tests). */
export interface HostedRuntime {
  start(options: unknown, tools: HeartTools): HostedAgent;
}

interface PendingCall {
  tool: string;
  input: unknown;
  resolve: (output: string) => void;
}

type Entry = { seq: number; kind: "event"; event: unknown } | { seq: number; kind: "end" };

interface Session {
  id: string;
  runtime: string;
  agent: HostedAgent;
  /** Every entry the heart has not acknowledged yet, in order. */
  journal: Entry[];
  seq: number;
  acked: number;
  ended: boolean;
  /** The heart connection that receives the output as it comes; null while no heart is attached. */
  subscriber: Link<Request, Message> | null;
  /** Tool calls the heart has not answered yet, by call id: sent again to the next heart that attaches. */
  calls: Map<number, PendingCall>;
}

/**
 * Runs agent sessions outside the heart, so a heart restart never stops them. Every output event is journalled until
 * the heart acknowledges it: a heart that attaches again receives everything it has not stored, then the rest as it
 * comes. A session goes when the heart closes it, or once its runtime ended and the heart stored its end.
 */
export class SupervisorHost {
  private sessions = new Map<string, Session>();
  private links = new Set<Link<Request, Message>>();
  private nextCall = 1;

  constructor(
    private readonly opts: {
      runtimes: Record<string, HostedRuntime>;
      version: string;
      /** The protocol it speaks; tests set an older one. Default: PROTOCOL_VERSION. */
      protocol?: number;
      pid?: number;
      log?: (message: string) => void;
      /** Told to shut down (a release replaces it): the process exits. Called after every session stopped. */
      onShutdown?: () => void;
    },
  ) {}

  /** A heart connected: serve its requests until the link closes. Its sessions keep running after that. */
  connect(link: Link<Request, Message>): void {
    this.links.add(link);
    link.onMessage((raw) => this.handle(link, raw));
    link.onClose(() => {
      this.links.delete(link);
      for (const s of this.sessions.values()) if (s.subscriber === link) s.subscriber = null;
    });
  }

  /** The protocol version this supervisor speaks. */
  get protocol(): number {
    return this.opts.protocol ?? PROTOCOL_VERSION;
  }

  list(): HostedInfo[] {
    return [...this.sessions.values()].map((s) => ({
      sessionId: s.id,
      runtime: s.runtime,
      ended: s.ended,
      acked: s.acked,
      seq: s.seq,
    }));
  }

  /** Stop every session and drop every heart (the supervisor is shutting down). */
  stop(): void {
    for (const s of this.sessions.values()) {
      this.dropCalls(s);
      s.agent.close();
    }
    this.sessions.clear();
    for (const link of [...this.links]) link.close();
  }

  private handle(link: Link<Request, Message>, raw: unknown): void {
    const parsed = Request.safeParse(raw);
    if (!parsed.success) {
      const id = typeof raw === "object" && raw !== null && "id" in raw ? raw.id : null;
      const error = `invalid request: ${parsed.error.message}`;
      if (typeof id === "number") link.send({ type: "reply", id, ok: false, error });
      else this.opts.log?.(error);
      return;
    }
    const req = parsed.data;
    if (req.op === "ack") {
      this.ack(req.sessionId, req.seq);
      return;
    }
    if (req.op === "tool_result") {
      const s = this.sessions.get(req.sessionId);
      const call = s?.calls.get(req.callId);
      if (!s || !call) return;
      s.calls.delete(req.callId);
      call.resolve(req.output);
      return;
    }
    try {
      const result = this.run(link, req);
      link.send({ type: "reply", id: req.id, ok: true, ...(result === undefined ? {} : { result }) });
      if (req.op === "attach") this.replay(req.sessionId);
    } catch (e) {
      link.send({ type: "reply", id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  private run(link: Link<Request, Message>, req: Exclude<Request, { op: "ack" | "tool_result" }>): unknown {
    switch (req.op) {
      case "hello":
        if (req.protocol !== undefined)
          this.opts.log?.(`a heart attached; it speaks protocol versions up to ${req.protocol}`);
        return {
          pid: this.opts.pid ?? process.pid,
          version: this.opts.version,
          protocol: this.protocol,
          sessions: this.list(),
        };
      case "shutdown":
        // Answer first: the reply would not reach the heart once its link is closed.
        queueMicrotask(() => {
          this.stop();
          this.opts.onShutdown?.();
        });
        return undefined;
      case "start": {
        if (this.sessions.has(req.sessionId)) throw new Error(`session ${req.sessionId} is already running`);
        const runtime = this.opts.runtimes[req.runtime];
        if (!runtime) throw new Error(`runtime "${req.runtime}" is not available in the supervisor`);
        const calls = new Map<number, PendingCall>();
        const tools: HeartTools = {
          call: (tool, input) =>
            new Promise((resolve) => {
              const callId = this.nextCall++;
              calls.set(callId, { tool, input, resolve });
              const s = this.sessions.get(req.sessionId);
              if (s?.calls === calls) this.ask(s, callId);
            }),
        };
        const session: Session = {
          id: req.sessionId,
          runtime: req.runtime,
          agent: runtime.start(req.options, tools),
          journal: [],
          seq: 0,
          acked: 0,
          ended: false,
          subscriber: link,
          calls,
        };
        this.sessions.set(session.id, session);
        // A call the runtime made while starting waited for the session to exist.
        for (const callId of calls.keys()) this.ask(session, callId);
        void this.pump(session);
        return undefined;
      }
      case "attach":
        this.session(req.sessionId).subscriber = link;
        return undefined;
      case "send":
        this.live(req.sessionId).agent.send(req.text);
        return undefined;
      case "interrupt":
        void this.live(req.sessionId)
          .agent.interrupt()
          .catch((e: unknown) => this.opts.log?.(`interrupt of ${req.sessionId} failed: ${String(e)}`));
        return undefined;
      case "close": {
        const s = this.sessions.get(req.sessionId);
        if (s) {
          this.sessions.delete(s.id);
          this.dropCalls(s);
          s.agent.close();
        }
        return undefined;
      }
    }
  }

  private session(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`unknown session ${id}`);
    return s;
  }

  private live(id: string): Session {
    const s = this.session(id);
    if (s.ended) throw new Error(`session ${id} has ended`);
    return s;
  }

  private replay(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    for (const entry of s.journal) this.deliver(s, entry);
    // The previous heart may have gone before answering: this one answers instead.
    for (const callId of s.calls.keys()) this.ask(s, callId);
  }

  /** Send a pending tool call to the attached heart; without one it waits for the next. */
  private ask(s: Session, callId: number): void {
    const call = s.calls.get(callId);
    if (!call || !s.subscriber) return;
    s.subscriber.send({ type: "tool_call", sessionId: s.id, callId, tool: call.tool, input: call.input });
  }

  /** The session is going: its runtime's pending tool calls get an answer, so none waits forever. */
  private dropCalls(s: Session): void {
    for (const call of s.calls.values()) call.resolve(`${call.tool} failed: the session ended.`);
    s.calls.clear();
  }

  private ack(id: string, seq: number): void {
    const s = this.sessions.get(id);
    if (!s || seq <= s.acked) return;
    s.acked = Math.min(seq, s.seq);
    s.journal = s.journal.filter((e) => e.seq > s.acked);
    // Everything the runtime said, its end included, is stored by the heart: nothing is left to keep.
    if (s.ended && s.acked >= s.seq) this.sessions.delete(id);
  }

  private async pump(s: Session): Promise<void> {
    try {
      for await (const event of s.agent.events) this.append(s, { seq: s.seq + 1, kind: "event", event });
    } catch (e) {
      this.append(s, {
        seq: s.seq + 1,
        kind: "event",
        event: { type: "error", message: `runtime failed: ${e instanceof Error ? e.message : String(e)}` },
      });
    }
    s.ended = true;
    this.append(s, { seq: s.seq + 1, kind: "end" });
  }

  private append(s: Session, entry: Entry): void {
    // A closed session's runtime may still finish its stream: nobody wants it any more.
    if (this.sessions.get(s.id) !== s) return;
    s.seq = entry.seq;
    s.journal.push(entry);
    this.deliver(s, entry);
  }

  private deliver(s: Session, entry: Entry): void {
    if (!s.subscriber) return;
    s.subscriber.send(
      entry.kind === "event"
        ? { type: "event", sessionId: s.id, seq: entry.seq, event: entry.event }
        : { type: "end", sessionId: s.id, seq: entry.seq },
    );
  }
}
