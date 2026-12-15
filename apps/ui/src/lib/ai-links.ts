/** Where the AI page lives (ADR 0091) and how links to the old Settings > AI resolve to it. */

import { AI_SECTION, currentSection } from "./settings-sections";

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
