import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadOpenSections,
  SETTING_CHOICES,
  SETTINGS_SECTIONS,
  type SectionStorage,
  sectionFromHash,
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
  it("ignores malformed fragments and accepts encoded AI links", () => {
    for (const hash of ["#%", "#%GG", "#%E0%A4"]) expect(sectionFromHash(hash)).toBe(null);
    expect(sectionFromHash("#%61i")).toBe("ai");
  });

  it("starts with every section collapsed on a device with no saved state", () => {
    expect([...loadOpenSections(fakeStorage())]).toEqual([]);
  });

  it("resolves links to the old AI sections to the AI id", () => {
    for (const hash of ["#runtimes", "#models", "#roles", "#ais", "#routing", "#ai"])
      expect(sectionFromHash(hash)).toBe("ai");
    expect(sectionFromHash("#feast")).toBe("feast");
    expect(sectionFromHash("")).toBeNull();
  });

  it("drops an old AI section from the saved open sections", () => {
    const storage = fakeStorage({ "boros:settings-open-sections": JSON.stringify(["ais", "feast"]) });
    expect([...loadOpenSections(storage)]).toEqual(["feast"]);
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

describe("the sessions section", () => {
  it("lists the sessions section so the start limits can be changed", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.key)).toContain("sessions");
  });
});

describe("the self-consumption section", () => {
  it("lists self-consumption and no Always Feasting section", () => {
    const keys = SETTINGS_SECTIONS.map((s) => s.key);
    expect(keys).toContain("selfConsumption");
    expect(keys).not.toContain("alwaysFeasting");
    const text = SETTINGS_SECTIONS.map((s) => `${s.title} ${s.help}`).join(" ");
    expect(text).not.toMatch(/always feasting|today we are feasting|reserve|boost/i);
  });

  it("explains the mode and the eligible risks", () => {
    const section = SETTINGS_SECTIONS.find((s) => s.key === "selfConsumption");
    expect(section?.help).toMatch(/mode on or off.*risks/);
  });

  it("offers the mode as on or off", () => {
    expect(SETTING_CHOICES["selfConsumption.mode"]).toEqual(["off", "on"]);
  });

  it("opens self-consumption for a link or saved state naming Always Feasting", () => {
    expect(sectionFromHash("#alwaysFeasting")).toBe("selfConsumption");
    const storage = fakeStorage({ "boros:settings-open-sections": JSON.stringify(["alwaysFeasting"]) });
    expect([...loadOpenSections(storage)]).toEqual(["selfConsumption"]);
  });
});
