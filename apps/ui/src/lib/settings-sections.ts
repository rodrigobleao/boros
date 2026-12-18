/** The sections of the Settings page, and which are open, remembered on this device. */

import { SELF_CONSUMPTION_MODES, type Settings } from "@boros/shared";

const STORAGE_KEY = "boros:settings-open-sections";

export type SectionStorage = Pick<Storage, "getItem" | "setItem">;

// A getter, because merely reading `window.localStorage` throws when the browser blocks storage.
const deviceStorage = (): SectionStorage => window.localStorage;

/** The AI id: ADR 0056 merged the Models, Roles, AI list and Routing sections into it, ADR 0091 moved it to /ai. */
export const AI_SECTION = "ai";

/** Ids of the sections the AI page replaced: a link or a saved state that names one resolves to the AI page. */
const MERGED_INTO_AI = new Set(["runtimes", "models", "roles", "ais", "ai-list", "routing"]);

/** Sections renamed since: a link or a saved state that names the old id opens the new one. */
const RENAMED: Record<string, string> = { alwaysFeasting: "selfConsumption" };

/** The section a section id stands for today. */
export function currentSection(id: string): string {
  return MERGED_INTO_AI.has(id) ? AI_SECTION : (RENAMED[id] ?? id);
}

export interface SettingsSection {
  key: keyof Settings;
  title: string;
  help: string;
}

/** The settings sections the page lists one by one, each with every value of its section. */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  { key: "feast", title: "Feast", help: "How eating shares the quota window and resumes after a reset." },
  {
    key: "selfConsumption",
    title: "Self-consumption",
    help: "Whether boros starts ready cards by itself (mode on or off), and the risks it may start.",
  },
  {
    key: "scheduler",
    title: "Agents",
    help: "Parallel agents adapt to your Mac and the queue; the ceiling is a safety stop.",
  },
  {
    key: "sessions",
    title: "Sessions",
    help: "How many agent sessions may start per minute, and how many that are not fangs may work at once.",
  },
  { key: "quality", title: "Quality", help: "Review rounds, failures, and which risks need your approval." },
  { key: "cards", title: "Cards", help: "How long a card's agent may go without progress." },
  {
    key: "interview",
    title: "Interview",
    help: "How the boros chat asks questions, and how many interview chats lick all keeps open at once when the judge answers (autonomous) or you do (manual).",
  },
  { key: "commands", title: "Commands", help: "Confirmations for command buttons." },
  { key: "transcripts", title: "Transcripts", help: "How long full agent transcripts are kept." },
  { key: "projects", title: "Projects", help: "Where new projects are created." },
  { key: "sandbox", title: "Sandbox", help: "What agents may reach. Changes ask for Face ID." },
  {
    key: "scope",
    title: "Write scope",
    help: "Protected paths: a fang's request to widen its write scope with one of them goes to the judge instead of being granted at once. Projects add their own patterns.",
  },
  { key: "web", title: "Web", help: "Port of the local server (restart needed)." },
];

/** Settings whose value is one of a fixed list: the page shows a select of those choices. */
export const SETTING_CHOICES: Record<string, readonly string[]> = {
  "selfConsumption.mode": SELF_CONSUMPTION_MODES,
};

/** The section a link's hash (`#ais`, `#roles`, `#ai`) opens; null when it names none. */
export function sectionFromHash(hash: string): string | null {
  let id: string;
  try {
    id = decodeURIComponent(hash.replace(/^#/, "")).trim();
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  return id === "" ? null : currentSection(id);
}

export function readSections(storage: () => SectionStorage = deviceStorage): Set<string> {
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

export function loadOpenSections(storage?: () => SectionStorage): Set<string> {
  const sections = readSections(storage);
  sections.delete(AI_SECTION);
  return sections;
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
