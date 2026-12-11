/**
 * What each chat's composer holds and was not sent yet, remembered on this device: leaving the chat or reloading
 * the page keeps it.
 */
import { type Composer, EMPTY, isArmable } from "./composer-command";

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const PREFIX = "boros:chat-draft:";

// A getter, because merely reading `window.localStorage` throws when the browser blocks storage.
const deviceStorage = (): DraftStorage => window.localStorage;

/** The composer a stored value stands for; null when it is not a draft. */
function parse(value: unknown): Composer | null {
  if (typeof value !== "object" || value === null || !("text" in value) || !("armed" in value)) return null;
  const { text, armed } = value;
  if (typeof text !== "string") return null;
  if (armed === null) return { text, armed, menu: null };
  return typeof armed === "string" && isArmable(armed) ? { text, armed, menu: null } : null;
}

export class ChatDrafts {
  private readonly composers = new Map<string, Composer>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: () => DraftStorage = deviceStorage) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * The chat's composer, the same object until it changes, as React's external stores require. Without a chat id
   * (the chat is still loading) it is held in memory only.
   */
  get(chatId: string | undefined): Composer {
    const key = chatId ?? "";
    let composer = this.composers.get(key);
    if (!composer) {
      composer = chatId ? this.load(chatId) : EMPTY;
      this.composers.set(key, composer);
    }
    return composer;
  }

  update(chatId: string | undefined, change: (composer: Composer) => Composer): void {
    const before = this.get(chatId);
    const next = change(before);
    if (next === before) return;
    this.composers.set(chatId ?? "", next);
    if (chatId) this.save(chatId, next);
    for (const listener of this.listeners) listener();
  }

  private load(chatId: string): Composer {
    try {
      const saved = this.storage().getItem(PREFIX + chatId);
      if (saved === null) return EMPTY;
      const composer = parse(JSON.parse(saved));
      if (composer) return composer;
      console.warn("Ignoring a saved chat draft: not a draft");
    } catch (e) {
      console.warn("Could not read the saved chat draft", e);
    }
    return EMPTY;
  }

  private save(chatId: string, { text, armed }: Composer): void {
    try {
      if (text === "" && armed === null) this.storage().removeItem(PREFIX + chatId);
      else this.storage().setItem(PREFIX + chatId, JSON.stringify({ text, armed }));
    } catch (e) {
      console.warn("Could not save the chat draft", e);
    }
  }
}
