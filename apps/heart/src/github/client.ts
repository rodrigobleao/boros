import { Octokit } from "octokit";
import { z } from "zod";

/**
 * The one way the heart talks to GitHub (ADR 0067). Every REST and GraphQL request of an Octokit built here passes
 * through one serial queue: one request in flight at a time, writes first and spaced apart, a whole-queue pause when
 * GitHub answers with `retry-after` or an exhausted rate limit, and reads held back while the rate budget its headers
 * report is down to the reserve kept for writes.
 */
export interface ClientLimits {
  /** Least milliseconds between two writes (GitHub asks for one second between mutating requests). */
  writeSpacingMs: number;
  /** How many times one request is sent again after a rate-limit answer before its error reaches the caller. */
  rateLimitRetries: number;
  /** Requests of a budget kept for writes: below it, reads fail at once until the budget resets. */
  readReserve: number;
}

/** What production uses when no settings reach the client (the CLI). Mirrors brain/defaults.yaml `github`. */
export const DEFAULT_LIMITS: ClientLimits = { writeSpacingMs: 1_000, rateLimitRetries: 3, readReserve: 100 };

/** No spacing and no reserve: tests that answer GitHub from memory. */
export const UNTHROTTLED: ClientLimits = { writeSpacingMs: 0, rateLimitRetries: 3, readReserve: 0 };

/** How long to wait on a secondary rate limit that names no time (GitHub's documented minimum). */
const SECONDARY_WAIT_MS = 60_000;

export interface ClientClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: ClientClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** One rate-limit budget (`core`, `graphql`…) as GitHub's last response reported it. */
export interface Budget {
  limit: number;
  remaining: number;
  /** Epoch milliseconds when it refills. */
  resetAt: number;
}

export interface ClientOptions {
  token: string;
  /** Replaces the network (tests). */
  fetch?: typeof globalThis.fetch;
  limits?: () => ClientLimits;
  clock?: ClientClock;
}

/** A read refused because the rate budget is down to the reserve kept for writes. */
export class RateBudgetError extends Error {
  constructor(
    readonly resource: string,
    readonly resetAt: number,
  ) {
    super(
      `GitHub ${resource} rate budget is down to the reserve kept for writes; reads resume at ${new Date(resetAt).toISOString()}`,
    );
    this.name = "RateBudgetError";
  }
}

const HeaderValues = z.record(z.string(), z.union([z.string(), z.number(), z.undefined()]));
type HeaderValues = z.infer<typeof HeaderValues>;

const Failure = z.object({
  status: z.number().optional(),
  message: z.string().optional(),
  response: z.object({ headers: HeaderValues }).optional(),
  /** GraphqlResponseError carries its headers here. */
  headers: HeaderValues.optional(),
  errors: z.array(z.object({ type: z.string().optional() }).loose()).optional(),
});

const Answer = z.object({ headers: HeaderValues });

interface Job {
  write: boolean;
  resource: string;
  /** Run the request through the queue's rules and settle its caller's promise. */
  start: () => Promise<void>;
}

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function header(headers: HeaderValues | undefined, name: string): number | null {
  const value = Number(headers?.[name]);
  return headers?.[name] !== undefined && Number.isFinite(value) ? value : null;
}

/** The serial queue behind every request (see the module comment). Exposed for its tests and for status. */
export class RequestQueue {
  private readonly writes: Job[] = [];
  private readonly reads: Job[] = [];
  private busy = false;
  private pausedUntil = 0;
  private lastWriteAt = Number.NEGATIVE_INFINITY;
  private readonly budgets = new Map<string, Budget>();

  constructor(
    private readonly limits: () => ClientLimits,
    private readonly clock: ClientClock,
  ) {}

  /** The queue's clock (epoch milliseconds). */
  now(): number {
    return this.clock.now();
  }

  /** The rate budgets GitHub reported, by resource. */
  budget(): Record<string, Budget> {
    return Object.fromEntries(this.budgets);
  }

  /** Epoch milliseconds until which every request waits (0: no pause). */
  pause(): number {
    return this.pausedUntil > this.clock.now() ? this.pausedUntil : 0;
  }

  run<T>(request: { write: boolean; resource: string }, send: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        ...request,
        start: () => this.execute(request, send).then(resolve, reject),
      };
      (request.write ? this.writes : this.reads).push(job);
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let job = this.next(); job; job = this.next()) {
        await job.start();
      }
    } finally {
      this.busy = false;
    }
  }

  private next(): Job | undefined {
    return this.writes.shift() ?? this.reads.shift();
  }

  private async execute<T>(job: { write: boolean; resource: string }, send: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.waitTurn(job);
      try {
        const answer = await send();
        const parsed = Answer.safeParse(answer);
        if (parsed.success) this.record(parsed.data.headers);
        return answer;
      } catch (e) {
        const failure = Failure.safeParse(e);
        const headers = failure.success
          ? (failure.data.response?.headers ?? failure.data.headers)
          : undefined;
        if (headers) this.record(headers);
        const wait = failure.success ? this.rateLimitWait(failure.data, headers) : null;
        if (wait === null || attempt >= this.limits().rateLimitRetries) throw e;
        // The whole queue waits: every other request would hit the same limit.
        this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + wait);
      } finally {
        if (job.write) this.lastWriteAt = this.clock.now();
      }
    }
  }

  private async waitTurn(job: { write: boolean; resource: string }): Promise<void> {
    const pause = this.pausedUntil - this.clock.now();
    if (pause > 0) await this.clock.sleep(pause);
    if (job.write) {
      const gap = this.lastWriteAt + this.limits().writeSpacingMs - this.clock.now();
      if (gap > 0) await this.clock.sleep(gap);
    }
    const budget = this.budgets.get(job.resource);
    if (!budget || budget.resetAt <= this.clock.now()) return;
    if (!job.write && budget.remaining <= this.limits().readReserve)
      throw new RateBudgetError(job.resource, budget.resetAt);
    if (job.write && budget.remaining <= 0) await this.clock.sleep(budget.resetAt - this.clock.now());
  }

  private record(headers: HeaderValues): void {
    const limit = header(headers, "x-ratelimit-limit");
    const remaining = header(headers, "x-ratelimit-remaining");
    const reset = header(headers, "x-ratelimit-reset");
    const resource = headers["x-ratelimit-resource"];
    if (limit === null || remaining === null || reset === null || typeof resource !== "string") return;
    this.budgets.set(resource, { limit, remaining, resetAt: reset * 1000 });
  }

  /** Milliseconds to wait before sending again, when GitHub refused for a rate limit; null for any other error. */
  private rateLimitWait(failure: z.infer<typeof Failure>, headers: HeaderValues | undefined): number | null {
    const retryAfter = header(headers, "retry-after");
    const exhausted = header(headers, "x-ratelimit-remaining") === 0;
    const reset = header(headers, "x-ratelimit-reset");
    const limited =
      failure.status === 429 ||
      (failure.status === 403 &&
        (retryAfter !== null || exhausted || /rate limit/i.test(failure.message ?? ""))) ||
      (failure.errors ?? []).some((e) => e.type === "RATE_LIMITED");
    if (!limited) return null;
    if (retryAfter !== null) return retryAfter * 1000;
    if (exhausted && reset !== null) return Math.max(1_000, reset * 1000 - this.clock.now());
    return SECONDARY_WAIT_MS;
  }
}

function isWrite(method: string, url: string, query: unknown): boolean {
  if (url === "/graphql") return typeof query === "string" && /^\s*mutation\b/.test(query);
  return MUTATING.has(method.toUpperCase());
}

/**
 * The heart's GitHub client: an Octokit whose requests all go through one RequestQueue. Octokit's own throttling is
 * off (the queue replaces it), and its retry plugin leaves rate limits to the queue.
 */
export class GitHubClient {
  readonly octokit: Octokit;
  readonly queue: RequestQueue;

  constructor(options: ClientOptions) {
    this.queue = new RequestQueue(options.limits ?? (() => DEFAULT_LIMITS), options.clock ?? realClock);
    this.octokit = new Octokit({
      auth: options.token,
      throttle: { enabled: false },
      retry: { doNotRetry: [400, 401, 403, 404, 410, 422, 429, 451] },
      ...(options.fetch ? { request: { fetch: options.fetch } } : {}),
    });
    this.octokit.hook.wrap("request", (request, opts) => {
      const query = "query" in opts ? opts.query : undefined;
      const url = String(opts.url);
      return this.queue.run(
        {
          write: isWrite(String(opts.method), url, query),
          resource: url === "/graphql" ? "graphql" : "core",
        },
        async () => request(opts),
      );
    });
  }
}
