import { PROJECT_STATUSES } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { orderProjects, PinnedProjects, PROJECT_DOT, revealTab } from "./projectTabs";

const registry = ["a", "b", "c", "d"].map((slug) => ({ slug }));
const slugs = (pinned: readonly string[]) => orderProjects(registry, pinned).map((p) => p.slug);

function fakeStorage(initial?: string) {
  const items = new Map<string, string>(initial === undefined ? [] : [["boros.pinnedProjects", initial]]);
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("orderProjects", () => {
  it("keeps the registry order when nothing is pinned", () => {
    expect(slugs([])).toEqual(["a", "b", "c", "d"]);
  });

  it("puts pinned projects first and the others in registry order", () => {
    expect(slugs(["d", "b"])).toEqual(["b", "d", "a", "c"]);
  });

  it("ignores a pinned project that is no longer registered", () => {
    expect(slugs(["gone", "c"])).toEqual(["c", "a", "b", "d"]);
  });
});

describe("PinnedProjects", () => {
  it("keeps a pin after a reload", () => {
    const storage = fakeStorage();
    new PinnedProjects(() => storage).toggle("c");
    expect(new PinnedProjects(() => storage).snapshot()).toEqual(["c"]);
  });

  it("unpins on the second toggle", () => {
    const pins = new PinnedProjects(() => fakeStorage('["c"]'));
    pins.toggle("c");
    expect(pins.snapshot()).toEqual([]);
  });

  it("tells its subscribers about a change", () => {
    const pins = new PinnedProjects(() => fakeStorage());
    const listener = vi.fn();
    pins.subscribe(listener);
    pins.toggle("a");
    expect(listener).toHaveBeenCalledOnce();
  });

  it("starts empty when the stored value is not readable", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(new PinnedProjects(() => fakeStorage("{not json")).snapshot()).toEqual([]);
  });

  it("drops stored values that are not slugs", () => {
    expect(new PinnedProjects(() => fakeStorage('["a", 3, null]')).snapshot()).toEqual(["a"]);
  });
});

describe("PROJECT_DOT", () => {
  it("labels every status in words", () => {
    expect(PROJECT_STATUSES.map((s) => PROJECT_DOT[s].label)).toEqual([
      "needs you",
      "blocked",
      "running",
      "idle",
    ]);
  });
});

describe("revealTab", () => {
  it("scrolls the tab into view without moving more than needed", () => {
    const scrollIntoView = vi.fn();
    revealTab({ scrollIntoView });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });
});
