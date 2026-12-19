import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { INCIDENTS_DIR } from "./restore";
import type { Step } from "./status";

/**
 * The subfolder of the incidents folder holding ladder episodes, apart from the database repair's and the repair
 * agent's incident files (restore.ts recordIncident), which the repair agent reads and appends to.
 */
export const EPISODES_DIR = "episodes";

/** How many lines of each heart log an incident file keeps. */
export const LOG_TAIL_LINES = 40;
/** How much of the end of a log is read to find its last lines. */
const TAIL_BYTES = 64 * 1024;
/** A longer log line is cut: a tail is for context, not a dump. */
const LINE_CHARS = 400;

/**
 * One episode of the ladder as an incident (HEART-172): from the first step the watchdog took for an unhealthy heart
 * until it is healthy again. The heart reads these files from `<stateDir>/incidents` when it is healthy, files each
 * episode once through its incidents service (a critical FIX card) and removes the file. They live in
 * `<stateDir>/incidents/episodes`. The heart reads them with its
 * own copy of this shape (apps/heart/src/heart/watchdog-incidents.ts): only add fields.
 */
export interface IncidentFile {
  version: 1;
  source: "watchdog";
  /** The episode's identity: one episode is one incident, however often its file is written. */
  id: string;
  /** When the episode began (its first step). */
  at: string;
  /** When the file was last written. */
  updatedAt: string;
  /** The kind of the step that began the episode. */
  kind: Step["kind"];
  /** Every step the watchdog took in the episode, oldest first. */
  steps: Step[];
  /** The last lines of the heart's logs, secrets and personal data masked. */
  logTail: string[];
  versions: {
    /** The heart version the watchdog saw, and the one before it. */
    heart: string | null;
    previousHeart: string | null;
    /** The Node version the watchdog runs on. */
    node: string;
  };
}

/** Writes (or rewrites) the episode's file atomically, named after its id. Returns the file. */
export function writeIncidentFile(stateDir: string, incident: IncidentFile): string {
  const dir = join(stateDir, INCIDENTS_DIR, EPISODES_DIR);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${incident.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(incident, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

/** The episode id of a step: its time and kind, safe as a file name. */
export function episodeId(step: Step): string {
  return `${step.at.replace(/[:.]/g, "-")}-${step.kind}`;
}

const MASKS: Array<[RegExp, string]> = [
  // Credentials inside URLs (https://user:secret@host).
  [/(\/\/)[^\s/@:]+:[^\s/@]+@/g, "$1***@"],
  // GitHub, OpenAI-style and Slack tokens, and JWTs.
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, "***"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "***"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "***"],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "***"],
  // Bearer tokens and secrets given as key=value or "key": "value".
  [/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***"],
  [
    /\b((?:access[_-]?)?token|secret|password|passwd|pwd|api[_-]?key|authorization|private[_-]?key)(["']?\s*[:=]\s*["']?)(?!bearer\s)[^\s"',;}]+/gi,
    "$1$2***",
  ],
  // Long hex strings (the CLI token, VAPID and other keys); commit shas (40) stay readable.
  [/\b[A-Fa-f0-9]{48,}\b/g, "***"],
  // E-mail addresses.
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "<email>"],
];

/** The line with tokens, secrets and e-mail addresses replaced. */
export function maskSecrets(line: string): string {
  let out = line;
  for (const [pattern, replacement] of MASKS) out = out.replace(pattern, replacement);
  return out;
}

/** The last `lines` lines of each log (masked, cut, prefixed with the log's name); a missing log is skipped. */
export function logTail(files: readonly string[], lines = LOG_TAIL_LINES): string[] {
  const out: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readEnd(file);
    } catch {
      // A log that is missing or unreadable has no tail to give.
      continue;
    }
    const tail = text
      .split("\n")
      .filter((l) => l.trim() !== "")
      .slice(-lines);
    for (const line of tail) out.push(`${basename(file)}: ${maskSecrets(line).slice(0, LINE_CHARS)}`);
  }
  return out;
}

function readEnd(file: string): string {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A cut first line is only part of a line.
    return size > length ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/** The heart's logs named in its launchd plist (StandardOutPath, StandardErrorPath); none when it cannot be read. */
export function heartLogFiles(plist: string): string[] {
  if (!existsSync(plist)) return [];
  try {
    const xml = readFileSync(plist, "utf8");
    const files: string[] = [];
    for (const key of ["StandardErrorPath", "StandardOutPath"]) {
      const value = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(xml)?.[1];
      if (value) files.push(unescapeXml(value));
    }
    return [...new Set(files)];
  } catch {
    // An unreadable plist only costs the log tail.
    return [];
  }
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
