import type { Card, ChatMessage, SessionInfo } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CardIntroBlock } from "./CardIntro";
import { Chat } from "./Chat";

// The tests run without a DOM or a router: the page's address and the board's pending changes stand in.
vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: "/p/app" }),
  useNavigate: () => () => Promise.resolve(),
  Link: () => null,
}));
vi.mock("./chat/useChatTimeline", () => ({
  useChatTimeline: (_session: string, messages: ChatMessage[] = []) => ({
    items: messages.map((message) => ({ kind: "stored", message })),
  }),
}));
vi.mock("./MicButton", () => ({ MicButton: () => null }));
vi.mock("./chat/MessageMeta", () => ({ MessageMeta: () => null }));
vi.mock("./chat/CopyButton", () => ({ CopyStatus: () => null, CopyButton: () => null }));
vi.mock("../lib/board-react", () => ({
  useOptimisticBoard: () => ({ board: null }),
  useBoardView: (_board: unknown, _project: string, cards: Card[] = []) => ({ cards }),
}));

const description = "The chat starts with the description.";
const card = {
  id: "UI-1",
  title: "Show the card first",
  type: "feat",
  risk: "low",
  status: "in_progress",
  description,
  acceptance: ["The block is first.", "It is not stored."],
} as Card;

const fang: SessionInfo = {
  id: "s1",
  project: "app",
  kind: "fang",
  state: "waiting_user",
  title: "UI-1 fang",
  cardId: "UI-1",
  runtime: "fake",
  tier: "standard",
  role: "fang",
  costUsd: 0,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
};

const reply: ChatMessage = {
  id: "m1",
  sessionId: "s1",
  role: "assistant",
  text: "First agent message",
  at: "2026-01-01T00:00:01Z",
};

function client(cards: Card[] = [card]): QueryClient {
  const qc = new QueryClient();
  qc.setQueryData(["cards", "app"], cards);
  qc.setQueryData(["messages", "s1"], [reply]);
  return qc;
}

const view = (session: SessionInfo, qc = client()) =>
  renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <Chat session={session} project="app" commands={false} />
    </QueryClientProvider>,
  );

describe("a card's chat", () => {
  it("shows the card above the first agent message of a fang", () => {
    const html = view(fang);
    for (const text of [card.title, "feat", "low risk", description, ...card.acceptance]) {
      expect(html).toContain(text);
      expect(html.indexOf(text, html.indexOf('aria-label="Card UI-1"'))).toBeLessThan(
        html.indexOf("First agent message"),
      );
    }
  });

  it("shows the card in a chew session", () => {
    expect(view({ ...fang, kind: "chew" })).toContain('aria-label="Card UI-1"');
  });

  it("shows the card in a lick interview chat", () => {
    const interview: SessionInfo = {
      ...fang,
      kind: "head",
      cardId: null,
      chat: { kind: "card", cardId: "UI-1", titleSource: "card", archivedAt: null },
    };
    expect(view(interview)).toContain(description);
  });

  it("keeps the card out of the transcript", () => {
    const qc = client();
    const html = view(fang, qc);
    expect(html.indexOf('aria-label="Card UI-1"')).toBeLessThan(html.indexOf('role="log"'));
    expect(qc.getQueryData(["messages", "s1"])).toEqual([reply]);
  });

  it("follows an edit of the description", () => {
    const qc = client();
    view(fang, qc);
    qc.setQueryData(["cards", "app"], [{ ...card, description: "A new description." }]);
    const html = view(fang, qc);
    expect(html).toContain("A new description.");
    expect(html).not.toContain("The chat starts with");
  });

  it("shows no card in a chat about none", () => {
    expect(view({ ...fang, kind: "head", cardId: null })).not.toContain('aria-label="Card ');
  });
});

describe("the card block on a phone", () => {
  const long = { ...card, description: "line\n".repeat(20) };
  const block = (shown: Card, expanded: boolean) =>
    renderToStaticMarkup(<CardIntroBlock card={shown} expanded={expanded} onToggle={() => {}} />);

  it("cuts a long card to its first lines, with 'show more'", () => {
    const html = block(long, false);
    expect(html).toContain("card-intro-clamped");
    expect(html).toContain("Show more");
  });

  it("shows all of it once expanded", () => {
    const html = block(long, true);
    expect(html).not.toContain("card-intro-clamped");
    expect(html).toContain("Show less");
  });

  it("offers nothing to expand on a short card", () => {
    const html = block(card, false);
    expect(html).not.toContain("card-intro-clamped");
    expect(html).not.toContain("<button");
  });
});

describe("the card block's reference", () => {
  const issueCard = { ...card, id: "web#12" };
  const block = (singleRepo: boolean) =>
    renderToStaticMarkup(
      <CardIntroBlock card={issueCard} expanded={false} onToggle={() => {}} singleRepo={singleRepo} />,
    );

  it("reads #number in a single-repo project", () => {
    expect(block(true)).toContain("#12 · ");
    expect(block(true)).toContain('aria-label="Card #12"');
  });

  it("reads repo#number in a multi-repo project", () => {
    expect(block(false)).toContain("web#12 · ");
  });
});
