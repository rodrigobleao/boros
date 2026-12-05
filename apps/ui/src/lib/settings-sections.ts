/** Which sections of the Settings page are open, remembered on this device. */

const STORAGE_KEY = "boros:settings-open-sections";

export type SectionStorage = Pick<Storage, "getItem" | "setItem">;

// A getter, because merely reading `window.localStorage` throws when the browser blocks storage.
const deviceStorage = (): SectionStorage => window.localStorage;

export function loadOpenSections(storage: () => SectionStorage = deviceStorage): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage().getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(saved)) {
      console.warn("Ignoring the saved open settings sections: not a list");
      return new Set();
    }
    return new Set(saved.filter((id): id is string => typeof id === "string"));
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
