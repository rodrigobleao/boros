import { MS_PER_SECOND } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StartSession } from "../claude-runtime.ts";
import { QUOTA_READ_LIMIT_MS } from "../constants.ts";
import { ClaudeQuota, quotaFrom } from "../quota.ts";
import { endGroupsLeft, refuseToEndGroup, untilEnded } from "../testing/processes.ts";
import {
  answer,
  sessionThatAnswers,
  sessionThatAnswersWhenTold,
  sessionThatHangs,
  sessionWithAProgram,
  type Usage,
} from "../testing/sessions.ts";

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

/** Waits until what is already queued has run, as the end of the input of a session, which comes after the reading. */
function everythingQueued(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("reading the quota of Claude", () => {
  it("asks Claude Code for the usage without sending the model anything, and ends the session", async () => {
    const { startSession, seen } = sessionThatAnswers(answer);
    const reading = await new ClaudeQuota(startSession).read();
    await everythingQueued();

    expect(reading.windows[0]).toMatchObject({ name: "5 hours", usedPercent: 42 });
    expect(seen).toEqual({
      sentAMessage: false,
      inputEnded: true,
      closed: true,
      tools: [],
      askedWith: [{ skipBehaviors: true }],
    });
  });

  it("leaves no timer behind once Claude Code answered, so that `boros quota` ends at once", async () => {
    vi.useFakeTimers();
    try {
      await new ClaudeQuota(sessionThatAnswers(answer).startSession).read();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails with a clear message when the SDK no longer has the request, and still ends the session", async () => {
    const { startSession, seen } = sessionThatAnswers(undefined);
    await expect(new ClaudeQuota(startSession).read()).rejects.toThrow("no longer has the request");
    expect(seen.closed).toBe(true);
  });
});

describe("a reading of the quota that Claude Code does not answer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fails once the limit passes, says why, and ends the session", async () => {
    vi.useFakeTimers();
    const { startSession, seen } = sessionThatHangs();
    const outcome = new ClaudeQuota(startSession).read().then(
      () => "answered",
      (error: unknown) => (error instanceof Error ? error.message : "not an error"),
    );

    await vi.advanceTimersByTimeAsync(QUOTA_READ_LIMIT_MS - 1);
    expect(await Promise.race([outcome, Promise.resolve("pending")])).toBe("pending");
    expect(seen).toMatchObject({ closed: false, aborted: false });

    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBe(
      `Claude Code did not answer the usage request within ${QUOTA_READ_LIMIT_MS / MS_PER_SECOND} seconds.`,
    );
    expect(seen).toEqual({ started: 1, closed: true, aborted: true });
  });

  it("ends the program it started and the programs that one started", async () => {
    vi.useFakeTimers();
    const { startSession, programs } = sessionWithAProgram("hangs");
    const failed = expect(new ClaudeQuota(startSession).read()).rejects.toThrow(
      "did not answer the usage request",
    );
    const running = await programs();
    expect(running).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(QUOTA_READ_LIMIT_MS);
    await failed;
    vi.useRealTimers();
    // A program left behind would make this wait for ever, and the time limit of the test tells it.
    await untilEnded(running);
  });
});

describe("the program of a reading of the quota", () => {
  it("is ended with the programs it started once Claude Code answered", async () => {
    const { startSession, programs } = sessionWithAProgram("answers");
    expect((await new ClaudeQuota(startSession).read()).windows[0]).toMatchObject({ name: "5 hours" });
    const running = await programs();
    expect(running).toHaveLength(2);
    // A program left behind would make this wait for ever, and the time limit of the test tells it.
    await untilEnded(running);
  });

  it("is ended with the programs it started when the usage request failed", async () => {
    const { startSession, programs } = sessionWithAProgram("fails");
    await expect(new ClaudeQuota(startSession).read()).rejects.toThrow("Claude Code broke.");
    const running = await programs();
    expect(running).toHaveLength(2);
    // A program left behind would make this wait for ever, and the time limit of the test tells it.
    await untilEnded(running);
  });

  it("is ended when the SDK no longer has the request", async () => {
    const { startSession, programs } = sessionWithAProgram("gone");
    await expect(new ClaudeQuota(startSession).read()).rejects.toThrow("no longer has the request");
    const running = await programs();
    expect(running).toHaveLength(1);
    // A program left behind would make this wait for ever, and the time limit of the test tells it.
    await untilEnded(running);
  });
});

describe("a reading of the quota whose program the system refuses to end", () => {
  afterEach(endGroupsLeft);

  const refusingToEnd = (usage: Usage) => {
    const { startSession, programs } = sessionWithAProgram(usage);
    let leader = 0;
    const refused: StartSession = (params) => {
      const session = startSession(params);
      void programs().then(([pid = 0]) => {
        leader = pid;
      });
      return Object.assign(session, { close: () => refuseToEndGroup(leader, "EINVAL") });
    };
    return { quota: new ClaudeQuota(refused), leaderNow: () => leader };
  };

  it("fails, and names the process group that may still be at work", async () => {
    const { quota, leaderNow } = refusingToEnd("answers");
    const failure: unknown = await quota.read().catch((thrown: unknown) => thrown);
    expect(leaderNow()).toBeGreaterThan(0);
    expect(failure).toEqual(
      new Error(`The programs of the process group ${leaderNow()} could not be ended: kill EINVAL.`),
    );
  });

  it("says first why the reading itself failed, when it failed too", async () => {
    const { quota, leaderNow } = refusingToEnd("fails");
    const failure: unknown = await quota.read().catch((thrown: unknown) => thrown);
    expect(failure).toEqual(
      new Error(
        `Claude Code broke. The programs of the process group ${leaderNow()} could not be ended: kill EINVAL.`,
      ),
    );
  });
});

describe("readings of the quota asked at the same time", () => {
  it("share one session, and the reading asked after they ended starts a new one", async () => {
    const { startSession, seen, answer: answerNow } = sessionThatAnswersWhenTold();
    const quota = new ClaudeQuota(startSession);
    const first = quota.read();
    const second = quota.read();
    answerNow();

    expect(await second).toEqual(await first);
    expect((await first).windows[0]).toMatchObject({ name: "5 hours", usedPercent: 42 });
    expect(seen.started).toBe(1);

    const third = quota.read();
    answerNow();
    await third;
    expect(seen.started).toBe(2);
  });

  it("start a new session after a reading that failed", async () => {
    const { startSession, seen } = sessionThatAnswers(undefined);
    let started = 0;
    const counting: StartSession = (params) => {
      started += 1;
      return startSession(params);
    };
    const quota = new ClaudeQuota(counting);
    await expect(quota.read()).rejects.toThrow("no longer has the request");
    await expect(quota.read()).rejects.toThrow("no longer has the request");
    expect(started).toBe(2);
    expect(seen.closed).toBe(true);
  });
});
