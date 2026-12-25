import { type Options, query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunReport, RunRequest, VendorRuntime } from "@boros/application";
import { INTERRUPT_GRACE_MS, SILENCE_AFTER_QUEUED_NOTICE_LIMIT_MS } from "./constants.ts";
import { guideIn } from "./guide.ts";
import { RunObserver } from "./observer.ts";
import { optionsFor } from "./options.ts";
import { readSessionRef, type SessionRef } from "./session-ref.ts";

/** A session of Claude Code under way: its messages, and the two ways to end it. */
export type Session = AsyncIterable<unknown> & {
  interrupt(): Promise<unknown>;
  close(): void;
};

/** How a session is started. The real one is `query` of the Claude Agent SDK. */
export type StartSession = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Session;

export type ClaudeParts = {
  readonly startSession?: StartSession;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
};

/**
 * What the agent is told, as the one message of a session that stays open. A session with an open
 * input can be interrupted and still say what it consumed, which a session started from a plain
 * text cannot.
 */
class OneMessage implements AsyncIterable<SDKUserMessage> {
  private readonly text: string;
  private release: () => void = () => {};
  private readonly closed = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  constructor(text: string) {
    this.text = text;
  }

  close(): void {
    this.release();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content: this.text }, parent_tool_use_id: null };
    await this.closed;
  }
}

/** A session that breaks before its first message, in place of one that could not even be started. */
function brokenSession(error: unknown): Session {
  const messages: AsyncIterator<unknown> = { next: () => Promise.reject(error) };
  return { [Symbol.asyncIterator]: () => messages, interrupt: async () => undefined, close: () => {} };
}

/** The session that `start` began, or one that breaks at once when `start` threw. */
function opened(start: () => Session): Session {
  try {
    return start();
  } catch (error) {
    return brokenSession(error);
  }
}

type SessionOutcome = { readonly report: RunReport; readonly tookNoTurn: boolean };

/** Whether a run left no trace of work, as when the session it meant to pick up could not be found. */
function consumedNothing(report: RunReport): boolean {
  const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = report.usage;
  return inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0;
}

/**
 * A runtime that carries out a run with Claude Code. It runs inside the process of the run, so it
 * remembers nothing by itself: finding a run that already happened is the job of whoever started
 * that process.
 */
export class ClaudeRuntime implements VendorRuntime {
  private readonly startSession: StartSession;
  private readonly environment: Readonly<Record<string, string | undefined>>;
  private readonly now: () => number;

  constructor(parts: ClaudeParts = {}) {
    this.startSession = parts.startSession ?? query;
    this.environment = parts.environment ?? process.env;
    this.now = parts.now ?? Date.now;
  }

  async start(request: RunRequest, stop?: AbortSignal): Promise<RunReport> {
    const before = request.session === undefined ? undefined : readSessionRef(request.session);
    const { report, tookNoTurn } = await this.session(request, before, stop);
    // A session that could not be picked up left nothing. The run starts over in a new one, told everything.
    const lostSession = report.ending.kind === "failed" && consumedNothing(report);
    const startsOver = before !== undefined && (lostSession || tookNoTurn) && !stop?.aborted;
    return startsOver ? (await this.session(request, undefined, stop)).report : report;
  }

  /** One session from its first message to its result. `before` is the session it picks up, if any. */
  private async session(
    request: RunRequest,
    before: SessionRef | undefined,
    stop: AbortSignal | undefined,
  ): Promise<SessionOutcome> {
    const abort = new AbortController();
    const told = before ? (request.brief.followUp ?? request.brief.opening) : request.brief.opening;
    const input = new OneMessage(told);
    const observer = new RunObserver(before, this.now(), request.limits, request.route.model);
    const options = optionsFor(request, {
      abort,
      environment: this.environment,
      // A reviewer takes no instruction from the change it reads, and the guide of the folder is part
      // of that change. It can still read the file, as it reads everything else.
      guide: request.purpose === "review" ? undefined : guideIn(request.workspace.path),
      resume: before?.id,
    });
    const session = opened(() => this.startSession({ prompt: input, options }));

    let lastResort: NodeJS.Timeout | undefined;
    const end = () => {
      // Asked to end, the session still says what it consumed. One that does not answer is ended.
      observer.stop();
      void session.interrupt().catch(() => undefined);
      lastResort = setTimeout(() => abort.abort(), INTERRUPT_GRACE_MS);
      lastResort.unref();
    };
    if (stop?.aborted) end();
    else stop?.addEventListener("abort", end, { once: true });

    let silence: NodeJS.Timeout | undefined;
    try {
      for await (const message of session) {
        clearTimeout(silence);
        if (observer.see(message) === "ended") break;
        if (observer.holdsOnlyAnswerToQueuedNotice()) {
          silence = setTimeout(() => abort.abort(), SILENCE_AFTER_QUEUED_NOTICE_LIMIT_MS);
        }
      }
    } catch (error) {
      observer.broke(error);
    } finally {
      stop?.removeEventListener("abort", end);
      clearTimeout(lastResort);
      clearTimeout(silence);
      input.close();
      session.close();
    }
    return { report: observer.report(this.now()), tookNoTurn: observer.isPutOffForNoTurn() };
  }
}
