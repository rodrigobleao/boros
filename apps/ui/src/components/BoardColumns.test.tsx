import type { Card, CardStatus, Idea } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ideaOutbox } from "../lib/idea-outbox";
import { BoardBody } from "./BoardBody";
import { BoardColumns, boardShowsColumns, EmptyBoard, IdeasSlot, LickAllButton } from "./BoardColumns";
import { BoardWithIdeas } from "./IdeasColumn";

// The device's storage, where the ideas not yet with the heart wait.
const device = vi.hoisted(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    },
  });
  return items;
});

vi.mock("../lib/board-react", () => ({ useBoardView: () => ({}), useOptimisticBoard: () => ({}) }));
vi.mock("./Chat", () => ({ Chat: () => null }));
vi.mock("./CardDetails", () => ({
  AttemptChip: () => null,
  BoardNotices: () => null,
  CardActions: () => null,
  CardDetailsModal: () => null,
  Loader: () => null,
  useCardAttempts: () => ({}),
}));

const card = (id: string, status: CardStatus): Card => ({
  id,
  title: id,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status,
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 1,
  acceptance: ["works"],
  createdAt: "2026-12-04T00:00:00Z",
  references: [],
});

const render = (cards: Card[]) =>
  renderToStaticMarkup(
    <BoardColumns cards={cards} renderCard={(c) => <p key={c.id}>{c.id}</p>} onCreate={() => {}} />,
  );
const headings = (html: string) => [...html.matchAll(/<\/span>([^<]+)(?:<!-- -->)? <span/g)].map((m) => m[1]);

describe("board", () => {
  it("renders only the columns that hold a card", () => {
    const html = render([card("APP-1", "done"), card("APP-2", "ready")]);
    expect(headings(html)).toEqual(["Ready", "Done"]);
    expect(html).not.toContain("Create new card");
  });

  it("adds a column when an update moves a card into it, and drops the emptied one", () => {
    expect(headings(render([card("APP-1", "ready")]))).toEqual(["Ready"]);
    expect(headings(render([card("APP-1", "in_progress")]))).toEqual(["In progress"]);
  });

  it("shows only the empty state when there are no cards", () => {
    const html = render([]);
    expect(html).toContain("Create new card");
    expect(html).not.toContain("<section");
    expect(html).not.toContain("<h2");
  });

  it("creates a card from the empty state's button", () => {
    const onCreate = vi.fn();
    const button = Children.toArray(EmptyBoard({ onCreate }).props.children).find(
      (child) => isValidElement<{ onClick: () => void }>(child) && child.type === "button",
    );
    if (!isValidElement<{ onClick: () => void }>(button)) throw new Error("the empty state has no button");
    button.props.onClick();
    expect(onCreate).toHaveBeenCalledOnce();
  });
});

describe("board columns' header", () => {
  const withExtra = (id: string, status: CardStatus, extra: Partial<Card>): Card => ({
    ...card(id, status),
    ...extra,
  });
  const renderWith = (cards: Card[], onLickAll?: (lane: string) => void) =>
    renderToStaticMarkup(
      <BoardColumns
        cards={cards}
        renderCard={(c) => <p key={c.id}>{c.id}</p>}
        onCreate={() => {}}
        onLickAll={onLickAll}
      />,
    );

  it("has no Queued column: cards the heart queued are in Ready", () => {
    const html = renderWith([withExtra("APP-1", "ready", { startQueue: { position: 1, reason: "x" } })]);
    expect(html).not.toContain("Queued");
    expect(headings(html)).toEqual(["Ready"]);
  });

  it("lists Ready in the heart's start order", () => {
    const html = renderWith([
      withExtra("APP-1", "ready", { startQueue: { position: 2, reason: "x" } }),
      withExtra("APP-2", "ready", { startQueue: { position: 1, reason: "x" } }),
    ]);
    expect(html.indexOf("APP-2")).toBeLessThan(html.indexOf("APP-1"));
  });

  it("shows an 'i' with the hold's text next to the Ready count when the cards are not starting", () => {
    const html = renderWith([
      withExtra("APP-1", "ready", { startHold: "quota: paused for the session window" }),
    ]);
    expect(html).toContain('aria-label="Why the Ready cards are not starting"');
    expect(html).toContain('title="quota: paused for the session window"');
  });

  it("shows no 'i' when nothing holds the Ready cards", () => {
    expect(renderWith([card("APP-1", "ready")])).not.toContain("not starting");
  });

  it("shows a Lick all button in each backlog lane that holds cards", () => {
    const html = renderWith(
      [
        withExtra("APP-1", "backlog", { backlog: "near-term" }),
        withExtra("APP-2", "backlog", { backlog: "long-term" }),
      ],
      () => {},
    );
    expect(html.match(/Lick all/g)).toHaveLength(2);
  });

  it("shows no Lick all button on the other columns, nor without a way to start it", () => {
    expect(renderWith([card("APP-1", "ready")], () => {})).not.toContain("Lick all");
    expect(renderWith([withExtra("APP-1", "backlog", {})])).not.toContain("Lick all");
  });

  it("starts lick all over the lane of the button's column", () => {
    const start = vi.fn();
    const button = LickAllButton({ lane: "long-term", start, busy: false, confirm: () => true });
    button.props.onClick();
    expect(start).toHaveBeenCalledWith("long-term");
  });

  it("asks before the near-term lane's Lick all starts", () => {
    const start = vi.fn();
    const confirm = vi.fn(() => true);
    LickAllButton({ lane: "near-term", start, busy: false, confirm }).props.onClick();
    expect(confirm).toHaveBeenCalledWith("Are you sure you want to lick all cards in the near-term lane?");
    expect(start).toHaveBeenCalledWith("near-term");
  });

  it("does not start lick all when the user cancels the question", () => {
    const start = vi.fn();
    LickAllButton({ lane: "near-term", start, busy: false, confirm: () => false }).props.onClick();
    expect(start).not.toHaveBeenCalled();
  });
});

const { CardItem } = await import("../routes/pages");

const fullCard = (extra: Partial<Card> = {}): Card => ({
  id: "web#7",
  title: "Do the thing",
  project: "my-project",
  repo: "web",
  type: "feat",
  risk: "medium",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  priority: "high",
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 1,
  acceptance: ["works"],
  createdAt: "2026-12-04T00:00:00Z",
  references: [],
  issue: { url: "https://github.com/o/r/issues/7", number: 7 } as Card["issue"],
  ...extra,
});

const renderItem = (c: Card): string =>
  renderToStaticMarkup(
    <CardItem
      project="my-project"
      card={c}
      pending={false}
      attempt={null}
      onOpen={() => {}}
      onEdit={() => {}}
      onBite={() => {}}
      onApprove={() => {}}
    />,
  );

describe("a card on the board", () => {
  it("shows its place in the queue in the top-left corner", () => {
    const html = renderItem(fullCard({ startQueue: { position: 2, reason: "x" } }));
    expect(html).toContain("#2");
    expect(html.indexOf("#2")).toBeLessThan(html.indexOf(">web#7"));
  });

  it("stacks risk and priority between the GitHub button and the edit icon", () => {
    const html = renderItem(fullCard());
    const at = (text: string) => html.indexOf(text);
    expect(at("GitHub")).toBeGreaterThan(-1);
    expect(at("GitHub")).toBeLessThan(at("medium risk"));
    expect(at("medium risk")).toBeLessThan(at("high</span>"));
    expect(at("high</span>")).toBeLessThan(at("Edit web#7"));
    expect(html).toContain("flex-col");
  });

  it("does not show the project name", () => {
    expect(renderItem(fullCard())).not.toContain("my-project");
  });

  it("shows an 'i' with the last attempt's error for a card that ran and is not finished", () => {
    const html = renderItem(fullCard({ status: "blocked", attemptCount: 3, attemptNote: "CI failed twice" }));
    expect(html).toContain('title="CI failed twice"');
  });

  it("shows no 'i' for a card that never ran or is finished", () => {
    expect(renderItem(fullCard({ attemptNote: "stale" }))).not.toContain("Why web#7 stopped");
    expect(renderItem(fullCard({ status: "done", attemptCount: 2, attemptNote: "old" }))).not.toContain(
      "Why web#7 stopped",
    );
  });

  it("shows the elapsed time of the running attempt", () => {
    const started = new Date(Date.now() - 65 * 60_000 - 5_000).toISOString();
    expect(renderItem(fullCard({ status: "in_progress", attemptStartedAt: started }))).toContain("1 h 05");
    expect(renderItem(fullCard({ status: "review", attemptStartedAt: started }))).toContain("1 h 05");
    expect(renderItem(fullCard({ status: "ready", attemptStartedAt: started }))).not.toContain("1 h 05");
  });
});

describe("a card's waiting state on the board", () => {
  it("shows the reason and the time waited, and nothing for a moving card", () => {
    const since = new Date(Date.now() - 25 * 60_000 - 5_000).toISOString();
    const html = renderItem(
      fullCard({ status: "review", waiting: { reason: "a.test fails on 2 cards", since, fixedBy: "FIX-9" } }),
    );
    expect(html).toContain("Waiting 25 min: a.test fails on 2 cards; FIX-9 fixes it");
    expect(renderItem(fullCard({ status: "review" }))).not.toContain("Waiting");
  });
});

describe("the elapsed timer", () => {
  it("shows 1 h 05 for an attempt started 65 minutes ago on the injected clock", async () => {
    const { ElapsedTimer } = await import("./CardReason");
    const started = "2026-12-11T10:00:00.000Z";
    const clock = { now: () => Date.parse(started) + 65 * 60_000, every: () => () => {} };
    expect(renderToStaticMarkup(<ElapsedTimer startedAt={started} clock={clock} />)).toContain("1 h 05");
  });
});

describe("board ideas", () => {
  const open = (id: string, text: string, createdAt: string): Idea => ({
    id,
    project: "app",
    text,
    status: "open",
    createdAt,
    sessionId: null,
  });
  // The heart lists a project's open ideas newest first; another project's ideas are under another key.
  const client = (ideas: Idea[]): QueryClient => {
    const qc = new QueryClient();
    qc.setQueryData(["ideas", "app"], ideas);
    qc.setQueryData(["ideas", "web"], [open("idea-0009", "another project's idea", "2026-12-03T00:00:00Z")]);
    return qc;
  };
  const keep = (pending: unknown[]) => {
    device.set("boros.ideaOutbox", JSON.stringify(pending));
    ideaOutbox().reload();
  };
  const board = (qc: QueryClient, cards: Card[] | undefined, failed = false) =>
    renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <BoardWithIdeas project="app" columnsShown={boardShowsColumns(cards, false)}>
          <BoardBody cards={cards} failed={failed} renderCard={() => null} onCreate={() => {}} />
        </BoardWithIdeas>
      </QueryClientProvider>,
    );
  afterEach(() => keep([]));

  it("puts the Ideas column before the other columns, listing the open ideas newest first", () => {
    const html = board(
      client([
        open("idea-0002", "newer idea\nits details", "2026-12-02T00:00:00Z"),
        open("idea-0001", "older idea", "2026-12-01T00:00:00Z"),
      ]),
      [card("APP-1", "ready")],
    );
    const ideas = html.indexOf('<section aria-label="Ideas"');
    expect(ideas).toBeGreaterThanOrEqual(0);
    expect(html.indexOf("<section")).toBe(ideas);
    expect(html.match(/<section/g)).toHaveLength(2);
    const [newer, older, ready] = ["newer idea", "older idea", "Ready"].map((t) => html.indexOf(t));
    expect(newer).toBeGreaterThan(ideas);
    expect(older).toBeGreaterThan(newer ?? 0);
    expect(ready).toBeGreaterThan(older ?? 0);
    expect(html).not.toContain("its details");
    expect(html).not.toContain("another project");
    expect(html.match(/>Interview</g)).toHaveLength(2);
    expect(html.match(/>Delete</g)).toHaveLength(2);
  });

  it("shows no Ideas column for a project without ideas", () => {
    expect(board(client([]), [card("APP-1", "ready")])).not.toContain('aria-label="Ideas"');
  });

  it("lists an idea kept on the device as Pending sync, above the heart's, newest first", () => {
    keep([
      { id: "idea-0003", project: "app", text: "kept first", savedAt: 1 },
      { id: "idea-0004", project: "app", text: "kept last", savedAt: 2 },
      { id: "idea-0005", project: "web", text: "elsewhere", savedAt: 3 },
    ]);
    const html = board(client([open("idea-0001", "with the heart", "2026-12-01T00:00:00Z")]), [
      card("APP-1", "ready"),
    ]);
    expect(html.match(/Pending sync/g)).toHaveLength(2);
    expect(html.indexOf("kept last")).toBeLessThan(html.indexOf("kept first"));
    expect(html.indexOf("kept first")).toBeLessThan(html.indexOf("with the heart"));
    expect(html).not.toContain("elsewhere");
  });

  it("shows a pending idea when the project has no kept cards and they could not be loaded", () => {
    keep([{ id: "idea-0003", project: "app", text: "offline thought", savedAt: 1 }]);
    const html = board(new QueryClient(), undefined, true);
    expect(html).toContain('aria-label="Ideas"');
    expect(html).toContain("offline thought");
    expect(html).toContain("Pending sync");
  });

  it("shows a pending idea once, next to the empty state, on a board without cards", () => {
    keep([{ id: "idea-0003", project: "app", text: "offline thought", savedAt: 1 }]);
    const html = board(client([]), []);
    expect(html.match(/offline thought/g)).toHaveLength(1);
    expect(html).toContain("Create new card");
  });

  it("knows when the board's body shows its columns, as BoardBody decides it", () => {
    const body = (cards: Card[] | undefined, waiting: boolean) =>
      renderToStaticMarkup(
        <IdeasSlot.Provider value={<section aria-label="Ideas" />}>
          <BoardBody
            cards={cards}
            failed={false}
            waiting={waiting}
            renderCard={() => null}
            onCreate={() => {}}
          />
        </IdeasSlot.Provider>,
      ).includes('aria-label="Ideas"');
    const cases: [Card[] | undefined, boolean][] = [
      [undefined, false],
      [[], false],
      [[card("APP-1", "ready")], true],
      [[card("APP-1", "cancelled")], true],
      [[card("APP-1", "cancelled")], false],
    ];
    for (const [cards, waiting] of cases)
      expect(boardShowsColumns(cards, waiting)).toBe(body(cards, waiting));
  });
});
