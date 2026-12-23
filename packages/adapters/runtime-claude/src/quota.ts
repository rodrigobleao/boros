import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { type Instant, InstantSchema } from "@boros/kernel";
import { z } from "zod";
import type { StartSession } from "./claude-runtime.ts";

/**
 * The request behind the `/usage` of Claude Code. The Agent SDK marks it as experimental and says
 * its name will change, so this file is the only place that names it. When it is gone, reading the
 * quota fails with a clear message and nothing else in boros is touched: boros waits for a runtime
 * by what a refused run says, not by this reading.
 */
const USAGE_REQUEST = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";

const REQUEST_GONE = "The Claude Agent SDK no longer has the request that reads the usage of the plan.";

const WindowSchema = z
  .object({ utilization: z.number().nullable(), resets_at: z.string().nullable() })
  .nullish();

const AnswerSchema = z.object({
  rate_limits_available: z.boolean(),
  rate_limits: z.object({ five_hour: WindowSchema, seven_day: WindowSchema }).nullable(),
});

/** How much of one limit of a plan is used, in the time that the limit counts. */
export type QuotaWindow = {
  /** What Claude calls the window, in words a person recognizes. */
  readonly name: string;
  /** How much of the window is used, from 0 to 100. Nothing when Claude does not say. */
  readonly usedPercent: number | undefined;
  /** When the window starts again. Nothing when Claude does not say. */
  readonly resetsAt: Instant | undefined;
};

/** The windows of an account. Empty when it has no limits by plan, as with a key paid by use. */
export type QuotaReading = {
  readonly windows: readonly QuotaWindow[];
};

/** The windows of a plan of Claude, by the names its own app uses. */
const WINDOWS = [
  { key: "five_hour", name: "5 hours" },
  { key: "seven_day", name: "7 days" },
] as const;

/** The input of a session that asks nothing of the model: it brings no message, and ends when told. */
export function noMessage(done: Promise<void>): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await done;
        return { done: true, value: undefined };
      },
    }),
  };
}

function windowOf(name: string, answered: z.infer<typeof WindowSchema>): QuotaWindow[] {
  if (!answered) return [];
  const resets = answered.resets_at === null ? Number.NaN : Date.parse(answered.resets_at);
  return [
    {
      name,
      usedPercent: answered.utilization ?? undefined,
      resetsAt: Number.isFinite(resets) ? InstantSchema.parse(resets) : undefined,
    },
  ];
}

/** The answer of Claude Code in the shape of boros. An account without plan limits has no windows. */
export function quotaFrom(answer: unknown): QuotaReading {
  const { rate_limits_available, rate_limits } = AnswerSchema.parse(answer);
  if (!rate_limits_available || rate_limits === null) return { windows: [] };
  return { windows: WINDOWS.flatMap(({ key, name }) => windowOf(name, rate_limits[key])) };
}

/**
 * Reads how much of the plan of Claude is used. It starts Claude Code, sends it no message, so no
 * model answers and nothing is spent, asks for the usage and ends the process.
 */
export class ClaudeQuota {
  private readonly startSession: StartSession;

  constructor(startSession: StartSession = query) {
    this.startSession = startSession;
  }

  async read(): Promise<QuotaReading> {
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const abort = new AbortController();
    const session = this.startSession({
      prompt: noMessage(done),
      options: {
        settingSources: [],
        persistSession: false,
        tools: [],
        permissionMode: "dontAsk",
        abortController: abort,
      },
    });
    try {
      const request: unknown = Reflect.get(session, USAGE_REQUEST);
      if (typeof request !== "function") throw new Error(REQUEST_GONE);
      return quotaFrom(await Reflect.apply(request, session, [{ skipBehaviors: true }]));
    } finally {
      finish();
      session.close();
      abort.abort();
    }
  }
}
