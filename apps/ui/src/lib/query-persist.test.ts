import type { Card } from "@boros/shared";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CardStorage, forgetCards, persistCards } from "./query-persist";

const card: Card = {
  id: "APP-1",
  title: "A card",
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priority: "normal",
  rank: null,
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
};

function storage(initial: Record<string, string> = {}): CardStorage & { items: Map<string, string> } {
  const items = new Map(Object.entries(initial));
  return {
    items,
    get length() {
      return items.size;
    },
    key: (i) => [...items.keys()][i] ?? null,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
}

const load = (qc: QueryClient, cards: Card[]) =>
  qc.fetchQuery({ queryKey: ["cards", "app"], queryFn: async () => cards, staleTime: 0 });

afterEach(() => vi.restoreAllMocks());

describe("persisted board cards", () => {
  it("gives a new page the cards the last one loaded", async () => {
    const store = storage();
    const before = new QueryClient();
    persistCards(before, store);
    await load(before, [card]);

    const after = new QueryClient();
    persistCards(after, store);
    expect(after.getQueryData(["cards", "app"])).toEqual([card]);
  });

  it("marks restored cards as old, so they are asked for again at once", () => {
    const qc = new QueryClient();
    persistCards(qc, storage({ "boros:cards:app": JSON.stringify([card]) }));
    expect(qc.getQueryState(["cards", "app"])?.dataUpdatedAt).toBe(0);
  });

  it("keeps the last known cards when a later request fails", async () => {
    const store = storage();
    const qc = new QueryClient();
    persistCards(qc, store);
    await load(qc, [card]);
    await qc
      .fetchQuery({
        queryKey: ["cards", "app"],
        queryFn: async (): Promise<Card[]> => {
          throw new Error("offline");
        },
        staleTime: 0,
        retry: false,
      })
      .catch(() => {});
    expect(JSON.parse(store.items.get("boros:cards:app") ?? "null")).toEqual([card]);
  });

  it("drops a stored entry that is not a card list", () => {
    const store = storage({ "boros:cards:app": '[{"id":1}]', "boros:cards:web": "not json" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const qc = new QueryClient();
    persistCards(qc, store);
    expect(qc.getQueryData(["cards", "app"])).toBeUndefined();
    expect(store.items.size).toBe(0);
  });

  it("leaves other queries out of the storage", async () => {
    const store = storage();
    const qc = new QueryClient();
    persistCards(qc, store);
    await qc.fetchQuery({ queryKey: ["state"], queryFn: async () => ({ secret: 1 }) });
    expect(store.items.size).toBe(0);
  });

  it("keeps working when the storage is full", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const qc = new QueryClient();
    persistCards(qc, {
      ...storage(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(await load(qc, [card])).toEqual([card]);
    expect(warn).toHaveBeenCalled();
  });

  it("forgets every project's cards when the session ends", () => {
    const store = storage({ "boros:cards:app": JSON.stringify([card]), other: "kept" });
    const qc = new QueryClient();
    persistCards(qc, store);
    forgetCards(qc, store);
    expect([...store.items.keys()]).toEqual(["other"]);
    expect(qc.getQueryData(["cards", "app"])).toBeUndefined();
  });
});
