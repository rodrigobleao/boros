import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import type { JudgeAnswer } from "../sessions/protocol";

afterEach(() => stopHeart());

const MINUTE = 60_000;
/** The evening of the burst: 25 judge questions released at once by a quota reset (FIX-234). */
const T0 = Date.parse("2026-12-10T22:30:00Z");
const JUDGE = "You are the boros judge";

/** A heart on an injected clock whose judge answers every question at once. */
function burstSetup() {
  let clock = T0;
  const t = setup(
    {
      respond: (opts, text) => {
        const id = /### Question (\S+)/.exec(text)?.[1] ?? "q";
        return opts.instructions.includes(JUDGE)
          ? `\`\`\`boros-judgement\n${JSON.stringify({ answers: [{ id, verdict: "research", why: "needs sources" }] })}\n\`\`\``
          : "ok";
      },
    },
    undefined,
    { now: () => new Date(clock) },
  );
  // The defaults (brain/defaults.yaml): heart tests raise them, as most start sessions faster than real work does.
  t.settings.update({ sessions: { startsPerMinute: 6, maxConcurrent: 4 } });
  /** When each judge session's runtime started, on the injected clock. */
  const startedAt: number[] = [];
  const judges = () => t.fake.sessions.filter((s) => s.instructions.includes(JUDGE)).length;
  const watch = () => {
    while (startedAt.length < judges()) startedAt.push(clock);
  };
  const ask = (h: Heart, i: number): Promise<JudgeAnswer[]> =>
    h.judge.judge({
      project: h.projects.get("app"),
      card: null,
      risk: null,
      questions: [{ id: `q${i}`, text: `Which folder does card APP-${i} need?`, options: ["a", "b"] }],
    });
  /** Let the judges admitted now answer and end, then move the clock and let the limiter release what it may. */
  const settle = async (h: Heart) => {
    await until(() => h.sessions.limiter.view().busy === 0);
    watch();
  };
  const advance = async (h: Heart, ms: number) => {
    clock += ms;
    h.sessions.limiter.pump();
    watch();
    await settle(h);
  };
  return { t, startedAt, ask, settle, advance, watch, judges };
}

/** No more than `max` starts in any window of a minute. */
function mostInAMinute(startedAt: number[]): number {
  let most = 0;
  for (const [i, at] of startedAt.entries()) {
    const inWindow = startedAt.slice(i).filter((s) => s < at + MINUTE).length;
    most = Math.max(most, inWindow);
  }
  return most;
}

describe("the 22:30 burst (HEART-167)", () => {
  it("25 judge questions released by a quota reset start at most 6 sessions per minute, and every one is answered", async () => {
    const b = burstSetup();
    const h = b.t.heart;
    // 25 questions waiting for the session window of the runtime to reset, as the scope narrowing left them.
    const answers: Array<Promise<JudgeAnswer[]>> = [];
    for (let i = 1; i <= 25; i++)
      h.judgeWaits.add({
        project: "app",
        runtime: "fake",
        window: "session",
        wake: () => answers.push(b.ask(h, i)),
      });
    h.quotaReset("fake", "session");
    expect(answers).toHaveLength(25);
    b.watch();
    expect(b.judges()).toBeLessThanOrEqual(6);
    await b.settle(h);
    for (let minute = 0; minute < 6 && b.judges() < 25; minute++) await b.advance(h, MINUTE);
    expect(b.startedAt).toHaveLength(25);
    expect(mostInAMinute(b.startedAt)).toBe(6);
    // Never dropped: every question got its verdict.
    const verdicts = (await Promise.all(answers)).flat();
    expect(verdicts.map((v) => v.verdict)).toEqual(Array(25).fill("research"));
  });

  it("after a restart, the work resumed at once goes through the new heart's limiter", async () => {
    const b = burstSetup();
    stopHeart();
    // The heart restarts on the same state: what it resumes asks for 10 judges at once.
    const h = new Heart({ ...b.t.heart.d });
    replaceHeart(h);
    const answers = Array.from({ length: 10 }, (_, i) => b.ask(h, i + 1));
    b.watch();
    expect(b.judges()).toBeLessThanOrEqual(6);
    expect(h.sessions.limiter.view().queue.length).toBeGreaterThanOrEqual(4);
    await b.settle(h);
    expect(b.judges()).toBe(6);
    await b.advance(h, MINUTE);
    expect(b.judges()).toBe(10);
    expect((await Promise.all(answers)).flat()).toHaveLength(10);
  });

  it("shows the sessions waiting to start in the project's status file", async () => {
    const b = burstSetup();
    const h = b.t.heart;
    b.t.settings.update({ sessions: { startsPerMinute: 1, maxConcurrent: 4 } });
    const answers = [b.ask(h, 1), b.ask(h, 2), b.ask(h, 3)];
    await h.status.write(h.projects.get("app"));
    const file = readFileSync(join(h.status.dir("app"), "cards.md"), "utf8");
    expect(file).toContain("## Session starts");
    expect(file).toContain("1/1 in the last minute");
    expect(file).toContain("2 waiting to start");
    expect(file).toMatch(/1\. judge app ".*" waiting 0m/);
    await b.advance(h, MINUTE);
    await b.advance(h, MINUTE);
    await Promise.all(answers);
  });
});
