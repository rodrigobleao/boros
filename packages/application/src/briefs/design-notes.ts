import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

// why: notes held to a limit only one by one made a brief that a run request refuses, and its run never started; held by "parses as a run request with every part of it as long as it may be"
const MAX_DESIGN_NOTES_SHOWN_CHARS = 60_000;

// why: every note that an intent names gets a line, and an intent that names thousands would make a brief too long to start; held by "names the first notes of an intent that names more than a brief has lines for, and says how many it leaves out"
export const MAX_DESIGN_NOTES_NAMED = 120;

// why: no trunk holds a file with a longer name, and a brief that repeated one as long as the intent would be too long to start; held by "are none for a name longer than the name of a file may be"
export const MAX_DESIGN_NOTE_NAME_CHARS = 255;
const FOLDER_OF_DESIGN_NOTES = "docs/design/";
const MAX_DESIGN_NOTE_PATH_CHARS = FOLDER_OF_DESIGN_NOTES.length + MAX_DESIGN_NOTE_NAME_CHARS;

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
  const named = new Set(Array.from(intent.matchAll(DESIGN_NOTE_STANDING_ALONE), ([path]) => path));
  return [...named].filter((path) => path.length <= MAX_DESIGN_NOTE_PATH_CHARS);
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
  const named = listDesignNotesNamedIn(intent);
  for (const path of named.slice(0, MAX_DESIGN_NOTES_NAMED)) {
    notes.push({ path, text: await app.workspaces.trunkFile(project, path) });
  }
  const told = joinDesignNotes(notes, app.policy.maxDesignNoteChars);
  const leftOut = named.length - notes.length;
  if (leftOut === 0) return told;
  return `${told}\n\nDesign notes that the request names too and this brief has no room to list: ${leftOut}.`;
}
