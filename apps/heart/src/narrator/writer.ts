import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionManager } from "../sessions/manager";
import type { Telling } from "./facts";
import type { NarrationInput, NarrationWriter } from "./narrator";

const INSTRUCTIONS = [
  "You are boros's narrator. You are given a language and a numbered list of narrations of boros's own log: for each,",
  "what happened, why, and what boros did or will do. Rewrite the three sentences of every narration in that",
  "language, plainly and briefly, keeping every id, number and name as it is. Do not read files, run commands or add",
  "facts.",
  "",
  "Answer with one ```boros-narration block holding a JSON list with one entry per narration,",
  '[{"n": 1, "what": "…", "why": "…", "did": "…"}], and nothing else.',
].join("\n");

const ok = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;

/**
 * The narrations inside a ```boros-narration block of a turn's text, by their number `n` (from 1): one entry per
 * asked narration, null where the answer has none or a bad one. Null when the text has no readable block.
 */
export function parseNarrations(text: string, count: number): Array<Telling | null> | null {
  const block = /```boros-narration\s*([\s\S]*?)```/.exec(text)?.[1];
  if (!block) return null;
  let list: unknown;
  try {
    list = JSON.parse(block);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const out: Array<Telling | null> = Array.from({ length: count }, () => null);
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const v = entry as Record<string, unknown>;
    const n = v.n;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > count) continue;
    if (ok(v.what) && ok(v.why) && ok(v.did)) out[n - 1] = { what: v.what, why: v.why, did: v.did };
  }
  return out;
}

/**
 * The writing role of the narrations: one short session of the cheap `scope` role for a whole batch of narrations
 * (the narrator decides when one is due), in an empty folder with no inspector tools, given only the structured
 * facts. A failed turn, a quota refusal or an answer without the block throws, so the narrator keeps its English
 * templates.
 */
export function sessionWriter(sessions: Pick<SessionManager, "start" | "send" | "end">): NarrationWriter {
  return async ({ language, items }: NarrationInput) => {
    const empty = mkdtempSync(join(tmpdir(), "boros-narrate-"));
    let id: string | null = null;
    try {
      id = sessions.start({
        project: null,
        kind: "judge",
        role: "scope",
        risk: null,
        title: `Narrate ${items.length} event(s)`,
        cardId: null,
        cwd: empty,
        level: "investigator",
        instructions: INSTRUCTIONS,
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        inspector: false,
      }).id;
      const list = items.map((item, i) => JSON.stringify({ n: i + 1, event: item.kind, ...item.facts }));
      const turn = await sessions.send(id, `Language: ${language}\n${list.join("\n")}`, "heart");
      if (turn.quota) throw new Error("the runtime refused for quota");
      if (turn.isError) throw new Error("the narration turn failed");
      const written = parseNarrations(turn.text, items.length);
      if (!written) throw new Error("the answer has no boros-narration block");
      return written;
    } finally {
      rmSync(empty, { recursive: true, force: true });
      if (id) sessions.end(id);
    }
  };
}
