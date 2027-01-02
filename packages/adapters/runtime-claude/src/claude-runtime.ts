import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Options, query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunReport, RunRequest, SaySession, VendorRuntime } from "@boros/application";
import { INTERRUPT_GRACE_MS, RESEARCH_FOLDER_PREFIX } from "./constants.ts";
import { type ExplainWhyNoCommandStarts, watchFoldersOfRun } from "./folders-of-run.ts";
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

/** Whether a run left no trace of work, as when the session it meant to pick up could not be found. */
function consumedNothing(report: RunReport): boolean {
  const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = report.usage;
  return inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0;
}

function putOffForFolder(report: RunReport, why: string): RunReport {
  return { ...report, ending: { kind: "postponed", why, unopened: true } };
}

type SessionPlace = {
  readonly workingFolder: string;
  readonly guide?: string | undefined;
  readonly before?: SessionRef | undefined;
  readonly explainWhyNoCommandStarts?: ExplainWhyNoCommandStarts | undefined;
  readonly saySession?: SaySession | undefined;
};

function saySessionWhenItChanges(saySession: SaySession | undefined): (session: string | undefined) => void {
  let lastSaid: string | undefined;
  return (session) => {
    if (session === undefined || session === lastSaid) return;
    lastSaid = session;
    saySession?.(session);
  };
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

  async start(request: RunRequest, stop?: AbortSignal, saySession?: SaySession): Promise<RunReport> {
    switch (request.access) {
      case "write":
      case "read":
        return this.runInWorkspace(request, stop, saySession);
      case "web":
        return this.researchInEmptyFolder(request, stop);
    }
  }

  private async runInWorkspace(
    request: RunRequest,
    stop: AbortSignal | undefined,
    saySession: SaySession | undefined,
  ): Promise<RunReport> {
    const workspace = request.workspace.path;
    const before = request.session === undefined ? undefined : readSessionRef(request.session);
    // why: a reviewer takes no instruction from the change it reads, and the guide is part of it; held by "hands no guide to a reviewer: the guide of the folder is part of the change it reads"
    const place = {
      workingFolder: workspace,
      guide: request.purpose === "review" ? undefined : guideIn(workspace),
      explainWhyNoCommandStarts: watchFoldersOfRun(request),
      saySession,
    };
    const report = await this.session(request, { ...place, before }, stop);
    // A session that could not be picked up left nothing. The run starts over in a new one, told everything.
    const lostSession = before !== undefined && report.ending.kind === "failed" && consumedNothing(report);
    return lostSession && !stop?.aborted ? this.session(request, place, stop) : report;
  }

  private async researchInEmptyFolder(
    request: RunRequest,
    stop: AbortSignal | undefined,
  ): Promise<RunReport> {
    const folder = mkdtempSync(join(tmpdir(), RESEARCH_FOLDER_PREFIX));
    try {
      const { session: _goneWithItsFolder, ...report } = await this.session(
        request,
        { workingFolder: folder },
        stop,
      );
      return report;
    } finally {
      rmSync(folder, { recursive: true });
    }
  }

  /** One session from its first message to its result. `before` is the session it picks up, if any. */
  private async session(
    request: RunRequest,
    { before, guide, workingFolder, explainWhyNoCommandStarts, saySession }: SessionPlace,
    stop: AbortSignal | undefined,
  ): Promise<RunReport> {
    const abort = new AbortController();
    const told = before ? (request.brief.followUp ?? request.brief.opening) : request.brief.opening;
    const input = new OneMessage(told);
    const observer = new RunObserver(before, this.now(), request.limits, request.access, request.route.model);
    const whyNeverStarted = explainWhyNoCommandStarts?.();
    if (whyNeverStarted !== undefined) return putOffForFolder(observer.report(this.now()), whyNeverStarted);

    let whyCallRefused: string | undefined;
    const options = optionsFor(request, {
      abort,
      environment: this.environment,
      guide,
      resume: before?.id,
      workingFolder,
      explainWhyNoCommandStarts:
        explainWhyNoCommandStarts &&
        (() => {
          whyCallRefused = explainWhyNoCommandStarts();
          return whyCallRefused;
        }),
    });
    const session = opened(() => this.startSession({ prompt: input, options }));

    let lastResort: NodeJS.Timeout | undefined;
    const end = () => {
      if (lastResort !== undefined) return;
      // Asked to end, the session still says what it consumed. One that does not answer is ended.
      observer.stop(this.now());
      void session.interrupt().catch(() => undefined);
      lastResort = setTimeout(() => abort.abort(), INTERRUPT_GRACE_MS);
      lastResort.unref();
    };
    if (stop?.aborted) end();
    else stop?.addEventListener("abort", end, { once: true });

    const saySessionIfItChanged = saySessionWhenItChanges(saySession);
    try {
      for await (const message of session) {
        const turn = observer.see(message, this.now());
        saySessionIfItChanged(observer.writeSessionAsBeforeRun());
        if (turn === "ended") break;
        // why: the refusal of a call reaches Claude Code before the order to stop, which may cut the hook short; held by "refuses the call before it tells the session to end"
        if (whyCallRefused !== undefined) end();
      }
    } catch (error) {
      observer.broke(error);
    } finally {
      stop?.removeEventListener("abort", end);
      clearTimeout(lastResort);
      input.close();
      session.close();
    }
    const report = observer.report(this.now());
    return whyCallRefused === undefined ? report : putOffForFolder(report, whyCallRefused);
  }
}
