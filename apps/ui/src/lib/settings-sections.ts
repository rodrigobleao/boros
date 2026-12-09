/** Which sections of the Settings page are open, remembered on this device. */

const STORAGE_KEY = "boros:settings-open-sections";

export type SectionStorage = Pick<Storage, "getItem" | "setItem">;

// A getter, because merely reading `window.localStorage` throws when the browser blocks storage.
const deviceStorage = (): SectionStorage => window.localStorage;

/** The one section holding the AI tools and the model of each action. */
export const AI_SECTION = "ai";

/** What led to the former "Models" and "Models per action" sections. */
const FORMER_AI_SECTIONS = new Set(["runtimes", "roles", "models", "models-per-action"]);

const currentSection = (id: string): string => (FORMER_AI_SECTIONS.has(id) ? AI_SECTION : id);

/** The section a link's fragment (`#roles`) opens; null when it names none of the AI ones. */
export function linkedSection(hash: string): string | null {
  return currentSection(hash.replace(/^#/, "")) === AI_SECTION ? AI_SECTION : null;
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
  return save(next, storage);
}

/** Returns the open sections with `id` open, and saves them. */
export function openSection(
  open: ReadonlySet<string>,
  id: string,
  storage: () => SectionStorage = deviceStorage,
): Set<string> {
  return save(new Set(open).add(id), storage);
}

function save(next: Set<string>, storage: () => SectionStorage): Set<string> {
  try {
    storage().setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch (e) {
    console.warn("Could not save the open settings sections", e);
  }
  return next;
}
