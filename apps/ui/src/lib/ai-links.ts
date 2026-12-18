/** Where the AI page lives (ADR 0091) and how links to the old Settings > AI resolve to it. */

import {
  AI_SECTION,
  currentSection,
  readSections,
  type SectionStorage,
  sectionFromHash,
  toggleSection,
} from "./settings-sections";

export const AI_PATH = "/ai";

/** True when a Settings section id (`ai`, `runtimes`, `models`, `roles`, `ais`, `ai-list`, `routing`) is now the AI page. */
export function isAiSection(id: string): boolean {
  return currentSection(id) === AI_SECTION;
}

/** True when a Settings link's hash (`#ais`, `#routing`, `#ai`) names what the AI page now holds. */
export function hashOpensAiPage(hash: string): boolean {
  return sectionFromHash(hash) === AI_SECTION;
}

// Remember the redirect across Settings mounts even if localStorage rejects the removal.
const consumed = new WeakSet<() => SectionStorage>();
const deviceStorage = (): SectionStorage => window.localStorage;

export function consumeSavedAiPage(storage: () => SectionStorage = deviceStorage): typeof AI_PATH | null {
  const sections = readSections(storage);
  if (!sections.has(AI_SECTION)) {
    consumed.delete(storage);
    return null;
  }
  if (consumed.has(storage)) return null;
  consumed.add(storage);
  toggleSection(sections, AI_SECTION, storage);
  return AI_PATH;
}
