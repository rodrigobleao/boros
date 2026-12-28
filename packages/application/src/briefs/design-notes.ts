import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

// why: notes held to a limit only one by one made a brief that a run request refuses, and its run never started; held by "parses as a run request with every part of it as long as it may be"
const MAX_DESIGN_NOTES_SHOWN_CHARS = 60_000;

const DESIGN_NOTE_STANDING_ALONE =
  /(?<=^|[\s"'“‘`(])docs\/design\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.md(?!\.*[\p{L}\p{N}_/-])/gu;

const HELD_BY_THE_TRUNK = "A design note that the request names, as the trunk holds it:";

const CUT_AT_THE_LIMIT =
  "This design note is longer than what a brief joins, so it was cut here. The rest of it is in the file";

const NO_ROOM_IN_THE_BRIEF =
  "The request names a design note that the trunk holds and this brief has no room for. Read it in the file:";

const NOT_HELD_BY_THE_TRUNK = "The request names a design note that the trunk does not hold:";

export type NamedDesignNote = { readonly path: string; readonly text: string | undefined };

export function listDesignNotesNamedIn(intent: string): string[] {
  return [...new Set(Array.from(intent.matchAll(DESIGN_NOTE_STANDING_ALONE), ([path]) => path))];
}

function tellDesignNote({ path, text }: NamedDesignNote, maxShownChars: number): string {
  if (text === undefined) return `${NOT_HELD_BY_THE_TRUNK} ${path}`;
  const heading = `${HELD_BY_THE_TRUNK} ${path}`;
  if (text.length <= maxShownChars) return `${heading}\n${text}`;
  if (maxShownChars === 0) return `${NO_ROOM_IN_THE_BRIEF} ${path}`;
  return `${heading}\n${text.slice(0, maxShownChars)}\n[${CUT_AT_THE_LIMIT} ${path}.]`;
}

export function joinDesignNotes(notes: readonly NamedDesignNote[], maxNoteChars: number): string {
  const told: string[] = [];
  let roomLeftChars = MAX_DESIGN_NOTES_SHOWN_CHARS;
  for (const note of notes) {
    const maxShownChars = Math.min(maxNoteChars, roomLeftChars);
    told.push(tellDesignNote(note, maxShownChars));
    roomLeftChars -= Math.min(note.text?.length ?? 0, maxShownChars);
  }
  return told.join("\n\n");
}

export async function joinDesignNotesFromTrunk(
  app: Pick<Application, "policy" | "workspaces">,
  project: ProjectConfig,
  intent: string,
): Promise<string> {
  const notes: NamedDesignNote[] = [];
  for (const path of listDesignNotesNamedIn(intent)) {
    notes.push({ path, text: await app.workspaces.trunkFile(project, path) });
  }
  return joinDesignNotes(notes, app.policy.maxDesignNoteChars);
}
