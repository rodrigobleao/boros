import type { StartSession } from "../claude-runtime.ts";
import { programThatHangs, stillRunning } from "./processes.ts";

/** What Claude Code answers to the usage request, for an account with a plan. */
export const answer = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 42, resets_at: "2026-12-21T22:00:00.000Z" },
    seven_day: { utilization: null, resets_at: null },
    seven_day_opus: { utilization: 3, resets_at: null },
  },
};

/** A session of Claude Code that answers the usage request, and notes how it was started and ended. */
export function sessionThatAnswers(usage: object | undefined) {
  const seen: {
    sentAMessage: boolean;
    inputEnded: boolean;
    closed: boolean;
    tools: string[];
    askedWith: unknown[];
  } = {
    sentAMessage: false,
    inputEnded: false,
    closed: false,
    tools: ["not read yet"],
    askedWith: [],
  };
  const startSession: StartSession = ({ prompt, options }) => {
    seen.tools = Array.isArray(options.tools) ? options.tools : seen.tools;
    void prompt[Symbol.asyncIterator]()
      .next()
      .then((first) => {
        seen.sentAMessage = !first.done;
        seen.inputEnded = first.done === true;
      });
    async function* silent(): AsyncGenerator<unknown> {}
    const methods = {
      interrupt: async () => undefined,
      close: () => {
        seen.closed = true;
      },
    };
    const request =
      usage === undefined
        ? {}
        : {
            usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async (...asked: unknown[]) => {
              seen.askedWith = asked;
              return usage;
            },
          };
    return Object.assign(silent(), methods, request);
  };
  return { startSession, seen };
}

/** A session whose usage request never settles, and that notes how often it was started and how it ended. */
export function sessionThatHangs() {
  const seen = { started: 0, closed: false, aborted: false };
  const startSession: StartSession = ({ options }) => {
    seen.started += 1;
    options.abortController?.signal.addEventListener("abort", () => {
      seen.aborted = true;
    });
    async function* silent(): AsyncGenerator<unknown> {}
    return Object.assign(silent(), {
      interrupt: async () => undefined,
      close: () => {
        seen.closed = true;
      },
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => new Promise(() => {}),
    });
  };
  return { startSession, seen };
}

/** A session that answers the usage request when the test says, and counts how often it was started. */
export function sessionThatAnswersWhenTold() {
  const seen = { started: 0 };
  let answerNow: () => void = () => {};
  const startSession: StartSession = () => {
    seen.started += 1;
    const answered = new Promise<object>((resolve) => {
      answerNow = () => resolve(answer);
    });
    async function* silent(): AsyncGenerator<unknown> {}
    return Object.assign(silent(), {
      interrupt: async () => undefined,
      close: () => {},
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => answered,
    });
  };
  return { startSession, seen, answer: () => answerNow() };
}

/** How the usage request of a session that starts a program ends: or the session has no such request. */
export type Usage = "answers" | "fails" | "hangs" | "gone";

/**
 * A session that starts, through the spawn hook that the reading gives it, a program that starts a
 * child of its own and never ends by itself. Its usage request settles once the program has said the
 * ids of both, so that the test knows what has to be ended.
 */
export function sessionWithAProgram(usage: Usage) {
  let programs: Promise<readonly number[]> = Promise.resolve([]);
  const startSession: StartSession = ({ options }) => {
    const started = options.spawnClaudeCodeProcess?.(programThatHangs());
    if (started) {
      // Without the request the reading ends before the program could say anything: only its id is known.
      programs =
        usage === "gone"
          ? Promise.resolve([Number(Reflect.get(started, "pid"))])
          : stillRunning(started.stdout);
    }
    const said = programs;
    const requests = {
      answers: async () => {
        await said;
        return answer;
      },
      fails: async () => {
        await said;
        throw new Error("Claude Code broke.");
      },
      hangs: () => new Promise(() => {}),
    };
    async function* silent(): AsyncGenerator<unknown> {}
    return Object.assign(
      silent(),
      { interrupt: async () => undefined, close: () => {} },
      usage === "gone" ? {} : { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: requests[usage] },
    );
  };
  return { startSession, programs: () => programs };
}
