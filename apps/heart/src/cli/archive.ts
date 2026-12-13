import { Archive } from "../archive/archive";

export const ARCHIVE_USAGE = [
  "boros archive cat <session>          print an archived session's messages",
  "boros archive events <from> <to>     print the archived system events between two dates (YYYY-MM-DD or ISO)",
].join("\n");

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION = /^[\w.-]{1,128}$/;

export interface ArchiveCliDeps {
  /** The archive folder of the heart's state folder (archiveIn(home)). */
  dir: string;
  say: (line: string) => void;
}

/** An ISO time from a date or a time; a bare date is its first moment (`end`: its last). Null when invalid. */
export function archiveTime(text: string, end = false): string | null {
  const iso = DATE.test(text) ? `${text}T${end ? "23:59:59.999" : "00:00:00.000"}Z` : text;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** `boros archive …` (HEART-162): reads the archive's files directly, so it works with the heart stopped too. */
export async function runArchive(args: string[], deps: ArchiveCliDeps): Promise<number> {
  const archive = new Archive({ dir: deps.dir, enabled: () => true });
  const [sub, ...rest] = args;
  if (sub === "cat" && rest.length === 1 && rest[0] && SESSION.test(rest[0])) {
    const found = await archive.session(rest[0]);
    if (!found) {
      deps.say(`no archived session ${rest[0]} in ${deps.dir}`);
      return 1;
    }
    for (const m of found.messages) deps.say(`[${m.at}] ${m.role}: ${m.text}`);
    return 0;
  }
  if (sub === "events" && rest.length === 2) {
    const from = archiveTime(rest[0] ?? "");
    const to = archiveTime(rest[1] ?? "", true);
    if (from && to) {
      for (const { type: _type, archivedAt: _archivedAt, ...e } of await archive.events(from, to))
        deps.say(JSON.stringify(e));
      return 0;
    }
  }
  deps.say(`usage: ${ARCHIVE_USAGE.replaceAll("\n", "\n       ")}`);
  return 1;
}
