/**
 * How a notification reads on a phone lock screen: a title that says what happened and names the card by its short
 * title, then a body of at most two short lines (what it means, then what boros does or the one thing the user must
 * do). Times are the user's own: local zone, 24-hour clock, "today at 13:30", never ISO, "UTC" or seconds.
 */

import { SETTINGS_SECTION_NAMES } from "@boros/shared";

export type NoticeLocale = "pt-BR" | "en";

export interface WhenOptions {
  /** The moment "today" and "12 min ago" are measured from. */
  now: Date;
  /** An IANA zone; the machine's own when left out. */
  timeZone?: string;
  locale?: NoticeLocale;
}

/** The most characters of one body line, and of a title. */
export const LINE_MAX = 90;
export const TITLE_MAX = 80;
/** The most lines of a body. */
export const BODY_LINES = 2;

const WORDS = {
  "pt-BR": {
    today: "hoje",
    tomorrow: "amanhã",
    yesterday: "ontem",
    at: "às",
    now: "agora",
    ago: (n: number) => `há ${n} min`,
    in: (n: number) => `em ${n} min`,
    months: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"],
    day: (d: number, month: string) => `${d} ${month}`,
  },
  en: {
    today: "today",
    tomorrow: "tomorrow",
    yesterday: "yesterday",
    at: "at",
    now: "now",
    ago: (n: number) => `${n} min ago`,
    in: (n: number) => `in ${n} min`,
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    day: (d: number, month: string) => `${month} ${d}`,
  },
} as const;

interface Local {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function localParts(at: Date, timeZone: string | undefined): Local {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: n("year"), month: n("month"), day: n("day"), hour: n("hour") % 24, minute: n("minute") };
}

const clock = (l: Local): string => `${String(l.hour).padStart(2, "0")}:${String(l.minute).padStart(2, "0")}`;
const dayNumber = (l: Local): number => Math.round(Date.UTC(l.year, l.month - 1, l.day) / 86_400_000);

/**
 * A moment as the user says it: "há 12 min" for the last hour (and "em 12 min" for the next), otherwise the day
 * ("hoje", "amanhã", "ontem", or the date) with the time.
 */
export function formatWhen(at: Date | string, options: WhenOptions): string {
  const date = typeof at === "string" ? new Date(at) : at;
  const w = WORDS[options.locale ?? "en"];
  if (Number.isNaN(date.getTime())) return "";
  const deltaMin = Math.round((options.now.getTime() - date.getTime()) / 60_000);
  if (deltaMin >= 0 && deltaMin < 1) return w.now;
  if (deltaMin >= 1 && deltaMin < 60) return w.ago(deltaMin);
  if (deltaMin < 0 && deltaMin > -60) return w.in(-deltaMin);
  const then = localParts(date, options.timeZone);
  const gap = dayNumber(then) - dayNumber(localParts(options.now, options.timeZone));
  const day =
    gap === 0
      ? w.today
      : gap === 1
        ? w.tomorrow
        : gap === -1
          ? w.yesterday
          : w.day(then.day, w.months[then.month - 1] ?? "");
  return `${day} ${w.at} ${clock(then)}`;
}

/** A moment as just the time of day, 24-hour, in the user's zone ("04:50"). */
export function formatClock(at: Date | string, timeZone?: string): string {
  const date = typeof at === "string" ? new Date(at) : at;
  return Number.isNaN(date.getTime()) ? "" : clock(localParts(date, timeZone));
}

/** Cut to `max` characters at a word, ending in an ellipsis. */
export function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/, "")}…`;
}

/** Cut to `max` characters keeping the end ("…ends like this"), for a title whose ending says what happened. */
export function clipStart(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `…${one.slice(one.length - (max - 1)).trimStart()}`;
}

/**
 * A headline: the subject (a card's short title) then what happened to it. A long subject is cut, never the part
 * that says what happened.
 */
export function headline(subject: string, what: string): string {
  return `${clip(subject, Math.max(12, TITLE_MAX - what.length - 1))} ${what}`;
}

/**
 * A notification: the title says what happened (the card by its short title), the body is what it means and then,
 * when there is one, what boros does or the one thing the user must do. Both lines are kept short.
 */
export function notice(title: string, meaning: string, next?: string): { title: string; body: string } {
  const lines = [meaning, next ?? ""].map((l) => clip(l, LINE_MAX)).filter((l) => l !== "");
  return { title: clipStart(title, TITLE_MAX), body: lines.join("\n") };
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** A commit hash: hex with a digit and a letter, so a plain number ("1500000 tokens") is not one. */
const HASH = /\b(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}\b/g;
/** A card id: `repo#12` or the legacy `APP-12`. */
export const CARD_ID = /\b(?:[A-Za-z][\w.-]*#\d+|[A-Z][A-Z0-9]*-\d+)\b/g;
/** A card id written as an issue reference; unlike `APP-12`, nothing else ("UTF-8") is written like it. */
const ISSUE_ID = /\b[A-Za-z][\w.-]*#\d+\b/g;
const BRANCH = /\b(?:feat|fix|chore|docs|refactor|test|perf|build|ci)\/[\w./-]+/g;
const BRANCH_NAME = /\b(?:on|from|onto|into|to) (?:main|master)\b/g;
const DOTTED = /\b[a-z]\w*(?:\.[a-z]\w*)+\b/gi;
/** A field or setting name (`approvalRisks`), never a product name (`iPhone`, `macOS`, `GitHub`). */
const CAMEL = /\b[a-z]{2,}(?:[A-Z][a-z0-9]+)+\b/g;
const SNAKE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
const PATH = /(?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)+/g;
const URL_TEXT = /\bhttps?:\/\/\S+/g;
const VALIDATION = /invalid|not valid|validation|schema|required|expected|malformed/i;
const JSON_TEXT = /[{}]|\[\s*(?:["{[\]\d]|true\b|false\b|null\b)/;
const SITE_ENDING = /\.(?:com|org|net|io|dev|app|ai|co|br)$/i;
const SECTIONS: ReadonlySet<string> = new Set(SETTINGS_SECTION_NAMES);

const matches = (re: RegExp, text: string): boolean => {
  re.lastIndex = 0;
  return re.test(text);
};

/** A dotted name is a setting (`quality.approvalRisks`, `scheduler.scopeCap`), not a domain, "node.js" or "e.g.". */
function settingName(dotted: string): boolean {
  const parts = dotted.split(".");
  if (parts.some((part) => matches(CAMEL, part) || matches(SNAKE, part))) return true;
  // Some sections are also names of sites ("github.com", "web.dev").
  return SECTIONS.has(parts[0] ?? "") && !SITE_ENDING.test(dotted);
}

/** A slash makes a file path when it is rooted, deep or ends in a file name; "$47/h", "1/2" and "OAuth/OIDC" are words. */
function filePath(text: string): boolean {
  const parts = text.split("/");
  if (/^\.{0,2}\//.test(text)) return parts.some((part) => /[a-z]/i.test(part));
  if (parts.every((part) => /^\d+$/.test(part))) return false;
  return parts.length > 2 || /\.[a-z]\w{0,4}$/i.test(parts[parts.length - 1] ?? "");
}

/** What belongs in the detail screen, in the order it is looked for; `is` tells a real one from an ordinary word. */
const MACHINE: ReadonlyArray<{ re: RegExp; is?: (match: string) => boolean }> = [
  { re: UUID },
  { re: HASH },
  { re: URL_TEXT },
  { re: BRANCH },
  { re: BRANCH_NAME },
  { re: ISSUE_ID },
  { re: /`[^`]*`/g },
  { re: DOTTED, is: settingName },
  { re: CAMEL },
  { re: SNAKE },
  { re: PATH, is: filePath },
];

/** Where machine detail was in a text, until its line is judged. */
const GONE = "";

/** A text without its JSON, arrays and objects innermost first, each left as a `GONE` mark. */
function withoutJson(text: string): string {
  let t = text;
  for (let before = ""; before !== t; ) {
    before = t;
    t = t.replace(/\{[^{}]*\}|\[[^[\]]*\]/g, GONE);
  }
  return t.replace(/[{}[\]]/g, GONE);
}

/** A word a sentence cannot end on once what followed it is gone. */
const DANGLING =
  /[\s:;,(–-]+(?:on|in|at|for|of|to|from|by|with|the|a|an|and|or|is|was|are|were|that|which|as|via|see|check|named|called)?$/i;

/**
 * One line as far as it reads well: whole when it holds no machine detail, otherwise what comes before the first one,
 * so no sentence is shown with words missing from its middle. Null when that says nothing: a validation error that
 * had such detail, or a few characters. `ids` also takes a legacy card id (`APP-12`) for machine detail, where the
 * text is known to name cards and not "UTF-8".
 */
function plainLine(line: string, ids = false): string | null {
  let t = line;
  for (const { re, is } of ids ? [...MACHINE, { re: CARD_ID }] : MACHINE)
    t = t.replace(re, (match) => (is && !is(match) ? match : GONE));
  const cut = t.indexOf(GONE);
  if (cut < 0) return t.replace(/\s+/g, " ").trim();
  if (VALIDATION.test(line)) return null;
  let head = t
    .slice(0, cut)
    .replace(/\b(?:Error|ZodError|ValidationError)\s*:/gi, "")
    .replace(/\s+/g, " ");
  for (let before = ""; before !== head; ) {
    before = head;
    head = head.replace(DANGLING, "");
  }
  head = head.trim();
  return head.length >= 12 ? head : null;
}

/**
 * A cause told to the user in a sentence. JSON, ids, branch names, commit hashes, setting and field names and links
 * stay in the detail screen; `fallback` is told when nothing readable is left, and always for a validation error that
 * had such detail: what is left of it would say nothing.
 */
export function plainReason(text: string, fallback: string): string {
  const said = plainLine(withoutJson(text).replace(/\s+/g, " "), true);
  const sentence = said?.split(/(?<=[.!?])\s/)[0] ?? "";
  return sentence.length >= 8 ? sentence : fallback;
}

/** What is wrong with a notification as a phone shows it; empty when it reads well. */
export function noticeProblems(title: string, body: string): string[] {
  const problems: string[] = [];
  const text = `${title}\n${body}`;
  if (/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) problems.push("an ISO time");
  if (/\bUTC\b/.test(text)) problems.push("UTC");
  if (/\b\d{1,2}:\d{2}:\d{2}\b/.test(text)) problems.push("seconds");
  if (JSON_TEXT.test(text)) problems.push("JSON");
  const lines = body.split("\n");
  if (lines.length > BODY_LINES) problems.push(`${lines.length} lines`);
  if (lines.some((l) => l.length > LINE_MAX)) problems.push("a line over the limit");
  if (title.length > TITLE_MAX) problems.push("a long title");
  return problems;
}

export interface PhoneOptions extends Omit<WhenOptions, "now"> {
  now: Date;
  /** A card's short title from its id, when known. */
  cardTitle?: (id: string) => string | null;
}

/** What a line that was only machine detail becomes. */
const DETAILS = "Open it for the details.";

/**
 * What a push shows, whatever the producer wrote: times in the user's zone, cards by their short title, no links,
 * no machine detail in the body, at most two short lines. Each line is cleaned by itself and only of what is machine
 * detail, so a body that already reads well ("holding about $47/h", a domain, "OAuth/OIDC") is shown as written. The
 * stored notification keeps the producer's whole text for the detail screen.
 */
export function phoneView(title: string, body: string, o: PhoneOptions): { title: string; body: string } {
  const when = (iso: string): string => formatWhen(iso, o);
  // A known card's title is put in after the cleaning, which must not read a title's own words as machine detail.
  const titles: string[] = [];
  const held = (index: string): string => titles[Number(index)] ?? "";
  const tidy = (text: string): string =>
    text
      .replace(
        /(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?(?: UTC)?/g,
        (all, day: string, time: string, zone: string | undefined) =>
          when(`${day}T${time}:00${zone ?? "Z"}`) || all,
      )
      .replace(/\b(\d{1,2}):(\d{2}) UTC\b/g, (_m, h: string, mi: string) => {
        const at = new Date(o.now);
        at.setUTCHours(Number(h), Number(mi), 0, 0);
        return formatClock(at, o.timeZone);
      })
      .replace(/\b(\d{1,2}:\d{2}):\d{2}\b/g, "$1")
      .replace(CARD_ID, (id) => {
        const known = o.cardTitle?.(id);
        return known ? `${titles.push(known) - 1}` : id;
      });
  const named = (text: string): string => text.replace(/(\d+)/g, (_m, i: string) => held(i));
  const shownTitle = named(tidy(title)).replace(URL_TEXT, "").replace(/\s+/g, " ").trim();
  const lines = withoutJson(tidy(body))
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => plainLine(l))
    // A line that was only machine detail is told once, as where to look.
    .map((l) => (l === null ? DETAILS : named(l)))
    .filter((l, i, all) => l !== "" && (l !== DETAILS || all.indexOf(l) === i))
    .slice(0, BODY_LINES)
    .map((l) => clip(l, LINE_MAX));
  return { title: clipStart(shownTitle, TITLE_MAX), body: lines.join("\n") };
}
