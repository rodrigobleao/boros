import { type MemoryItem, MemoryName, type UndoEntry } from "@boros/shared";
import { z } from "zod";
import type { Heart } from "../heart";
import { auditNote, describeMemoryAction } from "../heart/support";
import { BOROS_SLUG } from "../projects";
import type { HeadAction } from "../sessions/protocol";
import { type MemoryScope, MemoryStore } from "./store";

export type MemoryAction = Extract<HeadAction, { action: "remember" | "update" | "forget" }>;

/** Whether a head action is one of the memory actions. */
export function isMemoryAction(action: { action: string }): action is MemoryAction {
  return action.action === "remember" || action.action === "update" || action.action === "forget";
}

const stores = new WeakMap<Heart, MemoryStore>();

/** The heart's memory store, in the settings repository. */
export function memoryStore(heart: Heart): MemoryStore {
  let store = stores.get(heart);
  if (!store) {
    store = new MemoryStore(heart.d.paths.settingsRepo);
    stores.set(heart, store);
  }
  return store;
}

/** What an undo needs: where the item lives and what it held before (null: the action created it). */
const Undo = z.object({
  scope: z.union([z.literal("global"), z.object({ project: z.string() })]),
  name: MemoryName,
  previous: z.unknown().nullable(),
});

const undoKey = (id: string): string => `memory-undo:${id}`;

function scopeOf(chatProject: string | null, action: MemoryAction): MemoryScope {
  if (action.scope === "global") return "global";
  if (chatProject) return { project: chatProject };
  if (action.scope === "project") throw new Error(`${action.action} refused: this chat has no project`);
  return "global";
}

/**
 * Run a memory action for a head: validated, written at once to the settings repository, recorded with its source
 * chat, listed in the digest and kept for an undo. Throws with the reason (and changes nothing) when refused.
 * Resolves with the result for the head. `source` replaces the source chat when the item comes from elsewhere (the
 * user message a messages analysis quoted, boros#795).
 */
export function runMemoryAction(
  heart: Heart,
  chatProject: string | null,
  action: MemoryAction,
  origin: string | undefined,
  source?: string,
): string {
  const store = memoryStore(heart);
  const scope = scopeOf(chatProject, action);
  const where = scope === "global" ? "global" : `project ${scope.project}`;
  const existing = store.list(scope).items.find((i) => i.name === action.name) ?? null;
  const from = source ?? `chat ${origin ?? (chatProject ? `${chatProject} head` : "global head")}`;
  const refuse = (why: string): never => {
    throw new Error(`${action.action} refused: ${why}`);
  };
  switch (action.action) {
    case "remember":
      if (existing)
        refuse(
          `${action.name} already exists in the ${where} memory: use update to change it, or forget it first`,
        );
      store.write(scope, {
        name: action.name,
        description: action.description,
        type: action.type,
        body: action.body,
        source: from,
      });
      break;
    case "update": {
      if (!existing) return refuse(`${action.name} is not in the ${where} memory: use remember to add it`);
      store.write(scope, {
        name: action.name,
        description: action.description ?? existing.description,
        type: action.type ?? existing.type,
        body: action.body ?? existing.body,
        source: from,
      });
      break;
    }
    case "forget":
      if (!store.remove(scope, action.name)) refuse(`${action.name} is not in the ${where} memory`);
      break;
  }
  const entry = heart.audit(
    chatProject ?? BOROS_SLUG,
    action.name,
    action.action,
    `${describeMemoryAction(action)} (${where} memory)`,
    null,
  );
  heart.d.db.kvSet(undoKey(entry.id), JSON.stringify({ scope, name: action.name, previous: existing }));
  const done =
    action.action === "remember" ? "Remembered" : action.action === "update" ? "Updated" : "Forgot";
  return `${done} ${action.name} in the ${where} memory.${auditNote([entry.id])}`;
}

/** Take back a memory action: the previous content comes back, or the created item goes. Resolves with the note. */
export function undoMemoryAction(heart: Heart, entry: UndoEntry): string {
  const raw = heart.d.db.kvGet(undoKey(entry.id));
  if (!raw) throw new Error(`${entry.id} kept no previous memory`);
  const undo = Undo.parse(JSON.parse(raw));
  const store = memoryStore(heart);
  if (undo.previous === null) {
    store.remove(undo.scope, undo.name);
    return `${undo.name} was removed from the memory.`;
  }
  const previous = undo.previous as MemoryItem;
  store.write(undo.scope, {
    name: previous.name,
    description: previous.description,
    type: previous.type,
    body: previous.body,
    ...(previous.source ? { source: previous.source } : {}),
  });
  return `${undo.name} holds its previous content again.`;
}
