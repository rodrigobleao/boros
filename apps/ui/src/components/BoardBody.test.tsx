import type { Card } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

function Board() {
  const cards = useCards("app");
  return (
    <BoardBody
      cards={cards.data}
      failed={cards.isError}
      renderCard={(c) => <p key={c.id}>{c.title}</p>}
      onCreate={() => {}}
    />
  );
}

/** A freshly loaded page whose storage holds `stored`, and whose request for the cards never returns. */
function reload(stored: Card[] | null): string {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const items = new Map(stored ? [["boros:cards:app", JSON.stringify(stored)]] : []);
  const qc = new QueryClient();
  persistCards(qc, {
    length: items.size,
    key: (i) => [...items.keys()][i] ?? null,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <Board />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("the board after a reload", () => {
  it("renders the persisted cards before the request returns", () => {
    const html = reload([card(1), card(2)]);
    expect(html).toContain("Card 1");
    expect(html).toContain("Card 2");
    expect(html).not.toContain("Loading the board");
  });

  it("restores and renders a large board in under 300 ms", () => {
    const cards = Array.from({ length: 500 }, (_, i) => card(i + 1));
    const started = performance.now();
    expect(reload(cards)).toContain("Card 500");
    expect(performance.now() - started).toBeLessThan(300);
  });

  it("shows a skeleton, not an empty board, when nothing is persisted yet", () => {
    const html = reload(null);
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
