import type { CardStatus, SessionInfo } from "@boros/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SidebarActivityView } from "./SidebarActivity";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, params }: { children: React.ReactNode; params?: { session: string } }) => (
    <a href={`/fang/${params?.session}`}>{children}</a>
  ),
}));
vi.mock("../lib/project", () => ({ useSingleRepo: () => true }));
vi.mock("../lib/api", () => ({ api: vi.fn() }));
vi.mock("../lib/hooks", () => ({ useSessions: vi.fn(), useCards: vi.fn(), useHeart: vi.fn() }));

const session = (id: string, kind: SessionInfo["kind"], over: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  project: "app",
  kind,
  state: "running",
  title: `${kind} ${id}`,
  cardId: "APP-1",
  runtime: "claude",
  tier: "standard",
  role: "fang",
  costUsd: 0,
  startedAt: "2026-12-21T10:00:00.000Z",
  endedAt: null,
  ...over,
});
const card = (id: string, status: CardStatus) => ({ id, title: `Card ${id}`, status });
const render = (
  sessions: SessionInfo[],
  cards: ReturnType<typeof card>[],
  extra: Partial<Parameters<typeof SidebarActivityView>[0]> = {},
) => renderToStaticMarkup(<SidebarActivityView project="app" sessions={sessions} cards={cards} {...extra} />);

describe("the sidebar's running work", () => {
  it("shows one line for a card with a waiting fang and a running rescue, naming the rescue", () => {
    const html = render(
      [
        session("fang-1", "fang", { state: "waiting_user", startedAt: "2026-12-21T09:00:00.000Z" }),
        session("rescue-1", "rescue"),
      ],
      [card("APP-1", "in_progress")],
    );
    expect(html.match(/<a href=/g)).toHaveLength(2); // the line, and the older session folded under it
    expect(html).toContain(">rescue<");
    expect(html).toContain('href="/fang/rescue-1"');
    expect(html).toContain("1 more sessions");
    expect(html).toContain('href="/fang/fang-1"');
  });

  it("names each phase of a card", () => {
    const phase = (s: SessionInfo[], status: CardStatus, extra = {}) =>
      render(s, [card("APP-1", status)], extra);
    expect(phase([session("f", "fang")], "in_progress")).toContain(">writing<");
    expect(phase([session("f", "fang")], "review")).toContain(">fixing review<");
    expect(phase([session("f", "fang", { state: "waiting_user" })], "review")).toContain(">CI and merge<");
    expect(
      phase([session("f", "fang", { state: "waiting_user" }), session("c", "chew")], "review"),
    ).toContain(">being reviewed<");
    expect(phase([session("r", "rescue", { state: "waiting_user" })], "in_progress")).toContain(
      ">waiting for an answer<",
    );
    const paused = phase([session("f", "fang", { state: "waiting_user" })], "in_progress", {
      attempts: [{ cardId: "APP-1", state: "waiting-quota", sessionId: "f", kind: "fang" }],
      quotaResetsAt: () => "2026-12-21T15:30:00.000Z",
    });
    expect(paused).toContain("paused for quota until ");
  });

  it("lists a grooming or analysis session without a card under boros tasks, never as a fang or a rescue", () => {
    const html = render(
      [
        session("g", "rescue", { cardId: null, title: "Nightly grooming" }),
        session("a", "research", { cardId: null, title: "Analysis: backlog" }),
        session("p", "research", { cardId: null, title: "Planning the next milestone" }),
        session("m", "research", { cardId: null, title: "Postmortem of boros#12" }),
      ],
      [],
    );
    const [fangs, tasks] = html.split("boros tasks");
    expect(fangs).toContain("No agent is working");
    expect(tasks).toContain(">Grooming<");
    expect(tasks).toContain(">Analysis<");
    expect(tasks).toContain(">Planning<");
    expect(tasks).toContain(">Postmortem<");
    expect(html).not.toContain(">rescue<");
    expect(tasks).toContain("since ");
  });

  it("has a line for exactly the cards in In progress and In review on the board", () => {
    const cards = [
      card("APP-1", "in_progress"),
      card("APP-2", "review"),
      card("APP-3", "ready"),
      card("APP-4", "done"),
      card("APP-5", "blocked"),
    ];
    const sessions = [
      session("s1", "fang", { cardId: "APP-1" }),
      session("s4", "fang", { cardId: "APP-4" }),
      session("s5", "fang", { cardId: "APP-5" }),
    ];
    const html = render(sessions, cards);
    expect(html).toContain("fang s1");
    expect(html).toContain("Card APP-2");
    expect(html).not.toContain("APP-3");
    expect(html).not.toContain("APP-4");
    expect(html).not.toContain("APP-5");
  });
});
