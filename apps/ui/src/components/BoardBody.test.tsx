import type { Card } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCards } from "../lib/hooks";
import { persistCards } from "../lib/query-persist";
import { BoardBody } from "./BoardBody";

const card = (n: number): Card => ({
  id: `APP-${n}`,
  title: `Card ${n}`,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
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

const title = (c: Card) => <p key={c.id}>{c.title}</p>;

function Board({ renderCard }: { renderCard: (card: Card) => ReactNode }) {
  const cards = useCards("app");
  return <BoardBody cards={cards.data} failed={cards.isError} renderCard={renderCard} onCreate={() => {}} />;
}

/** A freshly loaded page whose storage holds `stored`, and whose request for the cards never returns. */
function reload(stored: Card[] | null, renderCard: (card: Card) => ReactNode = title) {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const items = new Map(stored ? [["boros:cards:app", JSON.stringify(stored)]] : []);
  const qc = new QueryClient();
  const getItem = vi.fn((k: string) => items.get(k) ?? null);
  persistCards(qc, {
    length: items.size,
    key: (i) => [...items.keys()][i] ?? null,
    getItem,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <Board renderCard={renderCard} />
    </QueryClientProvider>,
  );
  return { html, reads: getItem.mock.calls.length };
}

afterEach(() => vi.unstubAllGlobals());

describe("the board after a reload", () => {
  it("renders the persisted cards before the request returns", () => {
    const { html } = reload([card(1), card(2)]);
    expect(html).toContain("Card 1");
    expect(html).toContain("Card 2");
    expect(html).not.toContain("Loading the board");
  });

  // Counts the work instead of timing it: a wall-clock limit fails on a loaded machine.
  it("restores a large board with one storage read and renders each card once", () => {
    const cards = Array.from({ length: 500 }, (_, i) => card(i + 1));
    const renderCard = vi.fn(title);
    const { html, reads } = reload(cards, renderCard);
    expect(html).toContain("Card 500");
    expect(reads).toBe(1);
    expect(renderCard).toHaveBeenCalledTimes(cards.length);
  });

  it("shows a skeleton, not an empty board, when nothing is persisted yet", () => {
    const { html } = reload(null);
    expect(html).toContain("Loading the board");
    expect(html).not.toContain("No cards yet");
  });
});

describe("BoardBody", () => {
  const render = (cards: Card[] | undefined, failed = false) =>
    renderToStaticMarkup(
      <BoardBody
        cards={cards}
        failed={failed}
        renderCard={(c) => <p key={c.id}>{c.id}</p>}
        onCreate={() => {}}
      />,
    );

  it("shows no skeleton once the first load failed", () => {
    expect(render(undefined, true)).toBe("");
  });

  it("offers a new card on a board known to be empty", () => {
    expect(render([])).toContain("Create new card");
  });
});
