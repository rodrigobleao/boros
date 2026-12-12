import type { InterviewQueueView } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  actOnInterview,
  queueSections,
  queueSummary,
  setQueueMode,
  showsInterviews,
  startLickAll,
  stopLickAll,
} from "./interview-queue";

const view = (
  entries: InterviewQueueView["entries"],
  extra: Partial<InterviewQueueView> = {},
): InterviewQueueView => ({
  project: "app",
  lane: "near-term",
  mode: "autonomous",
  state: "running",
  maxParallel: 3,
  held: null,
  entries,
  startedAt: "2026-12-06T00:00:00Z",
  ...extra,
});
const entry = (card: string, state: "queued" | "open" | "waiting") => ({
  card,
  title: `Card ${card}`,
  state,
  skips: 0,
  sessionId: state === "queued" ? null : `chat-${card}`,
});

function fakes(response: unknown = { reply: "ok" }) {
  return { request: vi.fn(async (_m: string, _p: string, _b?: unknown): Promise<unknown> => response) };
}

describe("the lick all queue on the board", () => {
  it("lists interview chats, then the next queued cards up to a limit", () => {
    const v = view([
      entry("A-1", "open"),
      entry("A-2", "waiting"),
      entry("A-3", "queued"),
      entry("A-4", "queued"),
    ]);
    const s = queueSections(v, 1);
    expect(s.chats.map((e) => e.card)).toEqual(["A-1", "A-2"]);
    expect(s.upcoming.map((e) => e.card)).toEqual(["A-3"]);
    expect(s.more).toBe(1);
    expect(queueSections(null)).toEqual({ chats: [], upcoming: [], more: 0 });
  });

  it("summarises open, waiting and queued interviews and why it holds", () => {
    const v = view([entry("A-1", "open"), entry("A-2", "waiting"), entry("A-3", "queued")], {
      held: "the session window is at 95% (stop at 90%)",
    });
    expect(queueSummary(v)).toBe(
      "1 of 3 open · 1 waiting for you · 1 queued · autonomous · holding: the session window is at 95% (stop at 90%)",
    );
    expect(queueSummary(view([], { state: "stopping" }))).toContain("stopping: no new interview opens");
  });

  it("starts and stops lick all through the heart and returns its reply", async () => {
    const deps = fakes({ reply: "lick all over 3 cards" });
    expect(await startLickAll("app", "long-term", deps)).toBe("lick all over 3 cards");
    await stopLickAll("app", deps);
    expect(deps.request.mock.calls).toEqual([
      ["POST", "/api/projects/app/interviews", { lane: "long-term" }],
      ["POST", "/api/projects/app/interviews/stop"],
    ]);
  });

  it("skips, drops and switches the queue's mode", async () => {
    const deps = fakes(view([]));
    await actOnInterview("app", "A-1", "skip", deps);
    await actOnInterview("app", "A-2", "drop", deps);
    expect((await setQueueMode("app", "manual", deps)).project).toBe("app");
    expect(deps.request.mock.calls).toEqual([
      ["POST", "/api/projects/app/interviews/A-1/skip"],
      ["POST", "/api/projects/app/interviews/A-2/drop"],
      ["POST", "/api/projects/app/interviews/mode", { mode: "manual" }],
    ]);
  });
});

describe("showing the Interviews panel", () => {
  it("hides it when no card is in an interview", () => {
    expect(showsInterviews(null)).toBe(false);
    expect(showsInterviews(view([], { state: "paused" }))).toBe(false);
  });

  it("shows it for a running lick all, and while an interview is open", () => {
    expect(showsInterviews(view([], { state: "running" }))).toBe(true);
    expect(showsInterviews(view([entry("A-1", "open")], { state: "stopping" }))).toBe(true);
  });
});
