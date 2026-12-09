import { afterEach, describe, expect, it, vi } from "vitest";
import {
  linkedSection,
  loadOpenSections,
  openSection,
  type SectionStorage,
  toggleSection,
} from "./settings-sections";

function fakeStorage(initial: Record<string, string> = {}): () => SectionStorage {
  const data = new Map(Object.entries(initial));
  const storage: SectionStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
  return () => storage;
}

const unavailable = (): SectionStorage => {
  throw new Error("storage is disabled");
};

afterEach(() => vi.restoreAllMocks());

describe("settings sections", () => {
  it("starts with every section collapsed on a device with no saved state", () => {
    expect([...loadOpenSections(fakeStorage())]).toEqual([]);
  });

  it("expands a collapsed section", () => {
    const open = toggleSection(new Set(), "feast", fakeStorage());
    expect([...open]).toEqual(["feast"]);
  });

  it("collapses an expanded section", () => {
    const open = toggleSection(new Set(["feast"]), "feast", fakeStorage());
    expect([...open]).toEqual([]);
  });

  it("leaves the other sections as they were", () => {
    const before = new Set(["feast", "web"]);
    const open = toggleSection(before, "web", fakeStorage());
    expect([...open]).toEqual(["feast"]);
    expect([...before]).toEqual(["feast", "web"]);
  });

  it("restores the open sections after a reload", () => {
    const storage = fakeStorage();
    toggleSection(toggleSection(new Set(), "feast", storage), "changelog", storage);
    expect([...loadOpenSections(storage)]).toEqual(["feast", "changelog"]);
  });

  it("remembers that a section was collapsed again", () => {
    const storage = fakeStorage();
    toggleSection(toggleSection(new Set(), "feast", storage), "feast", storage);
    expect([...loadOpenSections(storage)]).toEqual([]);
  });

  it.each(["not json", '{"feast":true}', "null"])("ignores the unusable saved value %s", (saved) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect([...loadOpenSections(fakeStorage({ "boros:settings-open-sections": saved }))]).toEqual([]);
  });

  it("keeps only the text entries of a saved list", () => {
    const storage = fakeStorage({ "boros:settings-open-sections": '["feast",3,null]' });
    expect([...loadOpenSections(storage)]).toEqual(["feast"]);
  });

  it("starts collapsed and warns when storage cannot be read", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect([...loadOpenSections(unavailable)]).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("still toggles and warns when storage cannot be written", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect([...toggleSection(new Set(), "feast", unavailable)]).toEqual(["feast"]);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("links to the former Models and Roles sections", () => {
  it.each(["#runtimes", "roles", "#models", "#models-per-action", "#ai"])(
    "opens the AI tab for %s",
    (hash) => {
      expect(linkedSection(hash)).toBe("ai");
    },
  );

  it.each(["", "#feast"])("leaves %j alone", (hash) => {
    expect(linkedSection(hash)).toBeNull();
  });

  it("opens the AI tab once on a device that had a former section open", () => {
    const storage = fakeStorage({ "boros:settings-open-sections": '["runtimes","feast","roles"]' });
    expect([...loadOpenSections(storage)]).toEqual(["ai", "feast"]);
  });

  it("keeps an open section open and remembers it", () => {
    const storage = fakeStorage();
    openSection(openSection(new Set(), "ai", storage), "ai", storage);
    expect([...loadOpenSections(storage)]).toEqual(["ai"]);
  });
});
