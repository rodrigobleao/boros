import type { MemoryItem } from "@boros/shared";
import type { Heart } from "../heart";
import { memoryStore } from "./actions";
import type { MemoryScope, MemoryStore } from "./store";

/** The most characters of memory one session is told. */
export const MEMORY_LIMIT = 8000;

export interface MemorySection {
  /** The text for the instructions; empty when there is nothing to tell. */
  text: string;
  /** The items that did not fit, as `scope/name`. */
  left: string[];
}

const indexLine = (i: MemoryItem): string => `- [${i.name}](${i.scope}) — ${i.description}`;

const render = (item: MemoryItem): string =>
  `### ${item.name} (${item.scope}, ${item.type})\n${item.description}\n\n${item.body}`;

/**
 * The memory a session is told: an index line per item (the MEMORY.md shape) followed by each item's text, the most
 * recently updated first, until `limit` characters are used. Items that do not fit are named in `left`.
 */
export function buildMemorySection(items: MemoryItem[], limit = MEMORY_LIMIT): MemorySection {
  const sorted = [...items].sort((a, b) => b.updated.localeCompare(a.updated));
  const header = "## Memory\nWhat the user asked boros to remember. Index first, then each item.";
  const kept: MemoryItem[] = [];
  const left: string[] = [];
  let used = header.length;
  for (const item of sorted) {
    const cost = render(item).length + indexLine(item).length + 4;
    if (used + cost > limit) {
      left.push(`${item.scope}/${item.name}`);
      continue;
    }
    used += cost;
    kept.push(item);
  }
  if (kept.length === 0) return { text: "", left };
  const index = kept.map(indexLine).join("\n");
  return { text: `${header}\n\n${index}\n\n${kept.map(render).join("\n\n")}`, left };
}

/**
 * The memory section for a session of a head (`project` set), the global chat (`null`) or the judge; reports the
 * items left out as a heart problem. Fang, research, chew and rescue sessions never ask for it.
 */
export function memoryFor(heart: Heart, project: string | null, withProject = true): string {
  const store: MemoryStore = memoryStore(heart);
  const scopes: MemoryScope[] = ["global"];
  if (project && withProject) scopes.push({ project });
  const items = scopes.flatMap((s) => store.list(s).items);
  const { text, left } = buildMemorySection(items);
  if (left.length > 0)
    heart.problem(
      new Error(
        `memory over ${MEMORY_LIMIT} characters for ${project ?? "the global chat"}: left out ${left.join(", ")}`,
      ),
      "memory",
    );
  return text;
}
