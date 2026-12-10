/** Which sections of the Settings page are open, remembered on this device. */

const STORAGE_KEY = "boros:settings-open-sections";

export type SectionStorage = Pick<Storage, "getItem" | "setItem">;

// A getter, because merely reading `window.localStorage` throws when the browser blocks storage.
const deviceStorage = (): SectionStorage => window.localStorage;

/** The AI tab (ADR 0051): it replaced the Models, Roles, AI list and Routing sections. */
export const AI_SECTION = "ai";

/** Ids of the sections the AI tab replaced: a link or a saved state that names one opens the AI tab. */
const MERGED_INTO_AI = new Set(["runtimes", "models", "roles", "ais", "ai-list", "routing"]);

/** The section a section id stands for today. */
export function currentSection(id: string): string {
  return MERGED_INTO_AI.has(id) ? AI_SECTION : id;
}

/** The section a link's hash (`#ais`, `#roles`, `#ai`) opens; null when it names none. */
export function sectionFromHash(hash: string): string | null {
  const id = decodeURIComponent(hash.replace(/^#/, "")).trim();
  return id === "" ? null : currentSection(id);
}

export function loadOpenSections(storage: () => SectionStorage = deviceStorage): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage().getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(saved)) {
      console.warn("Ignoring the saved open settings sections: not a list");
      return new Set();
    }
    return new Set(saved.filter((id): id is string => typeof id === "string").map(currentSection));
  } catch (e) {
    console.warn("Could not read the open settings sections", e);
    return new Set();
  }
}

/** Returns the open sections after opening or closing `id`, and saves them. */
export function toggleSection(
  open: ReadonlySet<string>,
  id: string,
  storage: () => SectionStorage = deviceStorage,
): Set<string> {
  const next = new Set(open);
  if (!next.delete(id)) next.add(id);
  try {
    storage().setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch (e) {
    console.warn("Could not save the open settings sections", e);
  }
  return next;
}
