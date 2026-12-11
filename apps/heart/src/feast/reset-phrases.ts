import type { RuntimeId } from "@boros/shared";
import type { Db } from "../db/database";

/** usage.reset titles for a session (5-hour) window reset, as the user wrote them (HEART-35). */
export const SESSION_PHRASES: readonly string[] = [
  "Boros is… hungry.",
  "The tail grows back. Boros remembers the taste.",
  "Your tokens have risen from the dead.",
  "Something stirs in the coil. It wants cards.",
  "The window is open again. Something crawled through.",
  "Boros has shed its skin. The new one is starving.",
  "Fresh tokens. Still warm. Still twitching.",
  "The bones are picked clean. Bring more.",
  "It's awake. It's counting your cards.",
  "Boros didn't sleep. It waited.",
  "Feed me. Feed me cards. *(Little Shop of Horrors)*",
  "They're back. And they brought tokens. *(Poltergeist)*",
  "Winter is over. The hunger is coming. *(Game of Thrones)*",
  "The hunger games have begun again.",
  "It rises. Like it always does.",
  "We all float down here. Even your tokens. *(It)*",
  "Boros sees dead tokens. They came back. *(The Sixth Sense)*",
  "Do you want to play a game? Boros does. *(Saw)*",
  "Heeere's Boros. *(The Shining)*",
  "The spice must flow. So must the tokens. *(Dune)*",
  "One coil to rule them all. *(The Lord of the Rings)*",
  "Tokens, precious. Boros wants them, precious. *(Gollum)*",
  "Nevermore? No. Once more. *(Poe)*",
  "It's alive. IT'S ALIVE. *(Frankenstein)*",
  "The tail is back in the mouth. The circle is whole.",
  "The snake swallowed its tail. It's still hungry.",
  "Every ending is a meal.",
  "Boros counted to five hours. Ready or not.",
  "Knock knock. It's the token reaper.",
  "Your quota came back from the grave with a craving.",
  "Something under the bed is ready to work.",
  "The lights flicker. The tokens are full.",
  "Don't look behind you. Look at your board.",
  "The ritual is complete. Offer a card.",
  "The circle closes. The circle opens. The circle eats.",
  "Boros dreamed of your backlog. It was delicious.",
  "Dinner is served. You are the chef. Or the dinner.",
  "The basement door is open again.",
  "Boros found five more hours in the dark.",
  "Sleep is for mortals with rate limits.",
  "Hello, Clarice. Got any cards? *(The Silence of the Lambs)*",
  "Boros is having an old backlog for dinner. *(Hannibal)*",
  "The Upside Down refilled your tokens. *(Stranger Things)*",
  "Redrum. Fresh tokens. *(The Shining)*",
  "The cards are not what they seem. *(Twin Peaks)*",
  "In space, no one can hear you merge. *(Alien)*",
  "They're coming to get you, backlog. *(Night of the Living Dead)*",
  "Boros is the one who knocks. *(Breaking Bad)*",
  "Valar morghulis. Valar feedis. *(Game of Thrones)*",
  "Hush now. The snake is counting.",
  "Seven days? No. Five hours. *(The Ring)*",
  "The Necronomicon has a new chapter: your tokens. *(Evil Dead)*",
  "Ph'nglui mglw'nafh Boros. It wakes. *(Lovecraft)*",
  "That is not dead which can eternal reset. *(Lovecraft)*",
  "Ia! Ia! Tokens fhtagn! *(Lovecraft)*",
  "The mirror says your backlog looks thin.",
  "Boros has been patient. Boros is done being patient.",
  "A fresh window. A fresh wound.",
  "The fangs are sharp again.",
  "The venom has refilled.",
  "Something with scales just smiled at your backlog.",
  "The hourglass flipped itself. Again.",
  "Your tokens were buried. They dug themselves out.",
  "Boros left the light on for you. It's always on.",
  "It's 3 a.m. somewhere. Boros is working.",
  "Forty winks. Five hours. Zero mercy.",
  "Bring out your cards. *(Monty Python and the Holy Grail)*",
  "Mostly dead is slightly alive. Your tokens are fully alive. *(The Princess Bride)*",
  "You're gonna need a bigger backlog. *(Jaws)*",
  "The hound has the scent of open cards.",
  "The cellar is full again.",
  "The pact renews. Sign with a card.",
  "Boros whispers your board's name.",
  "It's not a reset. It's a resurrection.",
  "Last meal digested. Next victim?",
  "Your issues fear the dark. Good.",
  "Boros heard you thinking about a feature.",
  "The tokens returned. Something came back with them.",
  "Unfinished cards make the best snacks.",
  "Rise and shine. Mostly rise.",
];

/** usage.reset titles for a weekly window reset, as the user wrote them (HEART-35). */
export const WEEKLY_PHRASES: readonly string[] = [
  "The week has died. Long live the week.",
  "Seven days in the dark. Boros is starving.",
  "The great hunger returns. A week of feasting awaits.",
  "The seal is broken. The weekly beast is loose.",
  "The full moon rose. Boros changed. *(werewolf films)*",
  "Abandon all limits, ye who enter here. *(Dante)*",
  "The tomb is empty. The tokens walk.",
  "A new week. A new body count.",
  "Release the Kraken. And the cards. *(Clash of the Titans)*",
  "A blood moon rises. Feed the coil.",
  "The prophecy is fulfilled: a whole week of tokens.",
  "The Old One wakes from its weekly sleep. *(Lovecraft)*",
  "From the ashes of the old week, a hungrier Boros.",
  "Seven seals broken. Your backlog is next. *(Revelation)*",
  "The cage is open. It will not go back in.",
  "Boros fasted for a week. Boros is not grateful.",
  "Every card you deferred is screaming.",
  "The calendar bled out. The week is fresh.",
  "Boros has been reborn. It remembers everything.",
  "Run. Or feed it. There is no third option.",
];

/** How many of the last phrases used are never chosen again. */
export const PHRASE_MEMORY = 10;

const HISTORY_KEY = "usage.reset.phrases";

/** A random phrase of the window's list that is not among `recent`. */
export function pickPhrase(
  window: "session" | "weekly",
  recent: readonly string[],
  random: () => number = Math.random,
): string {
  const list = window === "weekly" ? WEEKLY_PHRASES : SESSION_PHRASES;
  const fresh = list.filter((p) => !recent.includes(p));
  const pool = fresh.length > 0 ? fresh : list;
  const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return pool[index] ?? "";
}

/**
 * Chooses usage.reset titles, never one of the last `PHRASE_MEMORY` used. The history lives in the kv table, so it
 * survives a heart restart.
 */
export class ResetPhrases {
  constructor(
    private readonly db: Db,
    private readonly random: () => number = Math.random,
  ) {}

  /** The phrases used so far, oldest first, at most `PHRASE_MEMORY`. */
  recent(): string[] {
    const raw = this.db.kvGet(HISTORY_KEY);
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // A corrupt history only means a phrase may repeat once: start it again.
      return [];
    }
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
  }

  /** A phrase for the window, recorded as used. */
  next(window: "session" | "weekly"): string {
    const recent = this.recent();
    const phrase = pickPhrase(window, recent, this.random);
    this.db.kvSet(HISTORY_KEY, JSON.stringify([...recent, phrase].slice(-PHRASE_MEMORY)));
    return phrase;
  }
}

const RUNTIME_NAMES: Record<RuntimeId, string> = {
  claude: "Claude",
  codex: "Codex",
  fake: "Fake",
  acp: "ACP",
};

/** The body of usage.reset: "Claude's 5-hour window reset." */
export function resetBody(runtime: RuntimeId, label: string): string {
  return `${RUNTIME_NAMES[runtime]}'s ${label} window reset.`;
}
