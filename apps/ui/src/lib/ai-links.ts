/** Where the AI page lives (ADR 0091) and how links to the old Settings > AI resolve to it. */

import {
  AI_SECTION,
  currentSection,
  readSections,
  type SectionStorage,
  toggleSection,
} from "./settings-sections";

export const AI_PATH = "/ai";

/** True when a Settings section id (`ai`, `runtimes`, `models`, `roles`, `ais`, `ai-list`, `routing`) is now the AI page. */
export function isAiSection(id: string): boolean {
  return currentSection(id) === AI_SECTION;
}

/** True when a Settings link's hash (`#ais`, `#routing`, `#ai`) names what the AI page now holds. */
export function hashOpensAiPage(hash: string): boolean {
  const id = decodeURIComponent(hash.replace(/^#/, "")).trim();
  return id !== "" && isAiSection(id);
}

export function consumeSavedAiPage(storage?: () => SectionStorage): typeof AI_PATH | null {
  const sections = readSections(storage);
  if (!sections.has(AI_SECTION)) return null;
  toggleSection(sections, AI_SECTION, storage);
  return AI_PATH;
}
