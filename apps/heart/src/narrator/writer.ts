import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionManager } from "../sessions/manager";
import type { Telling } from "./facts";
import type { NarrationInput, NarrationWriter } from "./narrator";

const INSTRUCTIONS = [
  "You are boros's narrator. You are given the facts of one event of boros's own log (what happened, why, and what",
  "boros did or will do) and a language. Rewrite the three sentences in that language, plainly and briefly, keeping",
  "every id, number and name as it is. Do not read files, run commands or add facts.",
  "",
  'Answer with one ```boros-narration block holding {"what": "…", "why": "…", "did": "…"} and nothing else.',
].join("\n");

/** The narration inside a ```boros-narration block of a turn's text, or null. */
export function parseNarration(text: string): Telling | null {
  const block = /```boros-narration\s*([\s\S]*?)```/.exec(text)?.[1];
  if (!block) return null;
  try {
    const v = JSON.parse(block) as Record<string, unknown>;
    const ok = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
    return ok(v.what) && ok(v.why) && ok(v.did) ? { what: v.what, why: v.why, did: v.did } : null;
  } catch {
    return null;
  }
}

/**
 * The writing role of the narrations: one short session of the cheap `scope` role, in an empty folder with no
 * inspector tools, given only the structured facts. A failed turn, a quota refusal or an answer without the block
 * throws, so the narrator stores its English template instead.
 */
export function sessionWriter(sessions: Pick<SessionManager, "start" | "send" | "end">): NarrationWriter {
  return async ({ event, language, facts }: NarrationInput) => {
    const empty = mkdtempSync(join(tmpdir(), "boros-narrate-"));
    let id: string | null = null;
    try {
      id = sessions.start({
        project: null,
        kind: "judge",
        role: "scope",
        risk: null,
        title: `Narrate event ${event.seq}`,
        cardId: null,
        cwd: empty,
        level: "investigator",
        instructions: INSTRUCTIONS,
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        inspector: false,
      }).id;
      const turn = await sessions.send(
        id,
        `Language: ${language}\nEvent: ${event.kind}\n${JSON.stringify(facts)}`,
        "heart",
      );
      if (turn.quota) throw new Error("the runtime refused for quota");
      if (turn.isError) throw new Error("the narration turn failed");
      const written = parseNarration(turn.text);
      if (!written) throw new Error("the answer has no boros-narration block");
      return written;
    } finally {
      rmSync(empty, { recursive: true, force: true });
      if (id) sessions.end(id);
    }
  };
}
