import { describe, expect, it } from "vitest";
import type { StartSession } from "./claude-runtime.ts";
import { ClaudeQuota, quotaFrom } from "./quota.ts";

const answer = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 42, resets_at: "2026-12-21T22:00:00.000Z" },
    seven_day: { utilization: null, resets_at: null },
    seven_day_opus: { utilization: 3, resets_at: null },
  },
};

describe("the usage of a plan of Claude, in the shape of boros", () => {
  it("has a window for the five hours and one for the seven days, with what the plan says of each", () => {
    expect(quotaFrom(answer)).toEqual({
      windows: [
        { name: "5 hours", usedPercent: 42, resetsAt: Date.parse("2026-12-21T22:00:00.000Z") },
        { name: "7 days", usedPercent: undefined, resetsAt: undefined },
      ],
    });
  });

  it("has no window when the account has no limits by plan, as with a key paid by use", () => {
    expect(quotaFrom({ rate_limits_available: false, rate_limits: null })).toEqual({ windows: [] });
    expect(quotaFrom({ rate_limits_available: true, rate_limits: null })).toEqual({ windows: [] });
  });

  it("leaves out a window that the plan does not have", () => {
    const onlyOne = {
      rate_limits_available: true,
      rate_limits: { five_hour: null, seven_day: answer.rate_limits.seven_day },
    };
    expect(quotaFrom(onlyOne).windows.map((window) => window.name)).toEqual(["7 days"]);
  });

  it("refuses an answer in a shape it does not know, instead of guessing", () => {
    expect(() => quotaFrom({ limits: [] })).toThrow();
  });
});

/** A session of Claude Code that answers the usage request, and notes how it was started and ended. */
function sessionThatAnswers(usage: object | undefined) {
  const seen = { sentAMessage: false, closed: false, tools: ["not read yet"] };
  const startSession: StartSession = ({ prompt, options }) => {
    seen.tools = Array.isArray(options.tools) ? options.tools : seen.tools;
    void prompt[Symbol.asyncIterator]()
      .next()
      .then((first) => {
        seen.sentAMessage = !first.done;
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
        : { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => usage };
    return Object.assign(silent(), methods, request);
  };
  return { startSession, seen };
}

describe("reading the quota of Claude", () => {
  it("asks Claude Code for the usage without sending the model anything, and ends the session", async () => {
    const { startSession, seen } = sessionThatAnswers(answer);
    const reading = await new ClaudeQuota(startSession).read();

    expect(reading.windows[0]).toMatchObject({ name: "5 hours", usedPercent: 42 });
    expect(seen).toEqual({ sentAMessage: false, closed: true, tools: [] });
  });

  it("fails with a clear message when the SDK no longer has the request, and still ends the session", async () => {
    const { startSession, seen } = sessionThatAnswers(undefined);
    await expect(new ClaudeQuota(startSession).read()).rejects.toThrow("no longer has the request");
    expect(seen.closed).toBe(true);
  });
});
