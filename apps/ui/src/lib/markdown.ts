/*
 * The chat's own markdown reader: bold, italic, inline code, links, headings, lists, blockquotes and fenced code.
 * It returns a tree that components turn into elements, so message text never becomes HTML. Whatever it does not
 * understand, or finds unfinished, stays as the text that was written.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "code"; lang: string; code: string }
  | { type: "quote"; children: Block[] }
  /** `start` is the first number of an ordered list; 1 for a bullet list. */
  | { type: "list"; ordered: boolean; start: number; items: Block[][] };

/** Deeper quotes, lists or emphasis than this stay as text, so no message can exhaust the stack. */
const MAX_DEPTH = 8;
/** The longest label or address a link may have; it bounds the search after every "[". */
const MAX_LINK = 2000;

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
const SAFE_HREF = /^(https?:\/\/|mailto:)\S+$/i;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;

interface Fence {
  block: Block;
  /** The line after the closing fence. */
  next: number;
}

/** The fenced block opening at `lines[at]`; null when that line opens none, or when it never closes. */
function readFence(lines: string[], at: number): Fence | null {
  const open = FENCE.exec(lines[at] ?? "");
  if (!open) return null;
  const [, indent = "", marker = "", lang = ""] = open;
  for (let i = at + 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (line.length >= marker.length && line === (marker[0] ?? "").repeat(line.length)) {
      const code = lines
        .slice(at + 1, i)
        .map((l) => l.slice(Math.min(indent.length, l.length - l.trimStart().length)))
        .join("\n");
      return { block: { type: "code", lang, code }, next: i + 1 };
    }
  }
  return null;
}

const isBlank = (line: string) => line.trim() === "";
const indentOf = (line: string) => line.length - line.trimStart().length;

/** Whether `line` ends the paragraph before it by starting another block. */
function interrupts(line: string): boolean {
  if (FENCE.test(line) || HEADING.test(line) || QUOTE.test(line)) return true;
  const item = ITEM.exec(line);
  // Only a list that starts at 1 may interrupt: "2024. Then" is usually a wrapped sentence.
  return item !== null && item[4] !== "" && (!/\d/.test(item[2] ?? "") || /^1[.)]$/.test(item[2] ?? ""));
}

function readList(lines: string[], at: number, depth: number): { block: Block; next: number } | null {
  const first = ITEM.exec(lines[at] ?? "");
  if (!first) return null;
  const indent = (first[1] ?? "").length;
  const ordered = /\d/.test(first[2] ?? "");
  const sibling = (line: string) => {
    const m = ITEM.exec(line);
    return m && (m[1] ?? "").length === indent && /\d/.test(m[2] ?? "") === ordered ? m : null;
  };
  const items: Block[][] = [];
  let i = at;
  for (let m = sibling(lines[i] ?? ""); m; m = sibling(lines[i] ?? "")) {
    const width = indent + (m[2] ?? "").length + 1;
    const body = [m[4] ?? ""];
    i++;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (isBlank(line)) {
        let j = i + 1;
        while (j < lines.length && isBlank(lines[j] ?? "")) j++;
        const after = lines[j];
        if (after !== undefined && indentOf(after) > indent) {
          body.push("");
          i++;
          continue;
        }
        // A blank line between two items does not end the list.
        if (after !== undefined && sibling(after)) i = j;
        break;
      }
      if (indentOf(line) <= indent) break;
      body.push(line.slice(Math.min(indentOf(line), width)));
      i++;
    }
    items.push(readBlocks(body, depth + 1));
  }
  const start = ordered ? Number.parseInt(first[2] ?? "1", 10) : 1;
  return { block: { type: "list", ordered, start, items }, next: i };
}

function readBlocks(lines: string[], depth: number): Block[] {
  if (depth > MAX_DEPTH) return [{ type: "paragraph", children: [{ type: "text", text: lines.join("\n") }] }];
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0)
      blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n").trim()) });
    paragraph = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (isBlank(line)) {
      flush();
      i++;
      continue;
    }
    if (FENCE.test(line)) {
      flush();
      const fence = readFence(lines, i);
      if (!fence) {
        // An unfinished fence: everything from here on is shown as written.
        const rest = lines.slice(i).join("\n").trim();
        blocks.push({ type: "paragraph", children: [{ type: "text", text: rest }] });
        return blocks;
      }
      blocks.push(fence.block);
      i = fence.next;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const title = (heading[2] ?? "").trim().replace(/(^|[ \t])#+$/, "");
      blocks.push({ type: "heading", level: (heading[1] ?? "").length, children: parseInline(title.trim()) });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? "")) {
        quoted.push((lines[i] ?? "").replace(QUOTE, ""));
        i++;
      }
      blocks.push({ type: "quote", children: readBlocks(quoted, depth + 1) });
      continue;
    }
    if (paragraph.length === 0 || interrupts(line)) {
      const list = readList(lines, i, depth);
      if (list) {
        flush();
        blocks.push(list.block);
        i = list.next;
        continue;
      }
    }
    paragraph.push(line);
    i++;
  }
  flush();
  return blocks;
}

const toLines = (source: string) => source.replace(/\r\n?/g, "\n").split("\n");

export function parseMarkdown(source: string): Block[] {
  return readBlocks(toLines(source), 0);
}

/** For text the user wrote: fenced blocks are set apart and everything else stays exactly as typed. */
export function parsePlain(source: string): Block[] {
  const lines = toLines(source);
  const blocks: Block[] = [];
  let plain: string[] = [];
  const flush = () => {
    const text = plain.join("\n").trim();
    if (text) blocks.push({ type: "paragraph", children: [{ type: "text", text }] });
    plain = [];
  };
  let i = 0;
  while (i < lines.length) {
    const fence = readFence(lines, i);
    if (fence) {
      flush();
      blocks.push(fence.block);
      i = fence.next;
      continue;
    }
    plain.push(lines[i] ?? "");
    i++;
  }
  flush();
  return blocks;
}

const runLength = (s: string, at: number) => {
  let n = 1;
  while (s[at + n] === s[at]) n++;
  return n;
};

/** Where the code span opening with `n` backticks at `at` closes; -1 when it does not. */
function closingTicks(s: string, at: number, n: number): number {
  for (let i = s.indexOf("`", at + n); i !== -1; ) {
    const length = runLength(s, i);
    if (length === n) return i;
    i = s.indexOf("`", i + length);
  }
  return -1;
}

/** Where emphasis opened by `n` markers at `at` closes; -1 when it does not. */
function closingEmphasis(s: string, at: number, n: number): number {
  const marker = s[at] ?? "";
  let i = at + n;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      i += 2;
    } else if (c === "`") {
      const ticks = runLength(s, i);
      const end = closingTicks(s, i, ticks);
      i = end === -1 ? i + ticks : end + ticks;
    } else if (c === marker) {
      const length = runLength(s, i);
      const closes =
        !/\s/.test(s[i - 1] ?? " ") && (marker !== "_" || !WORD.test(s[i + length] ?? " ")) && i > at + n;
      // A single marker right after a slash is a file pattern such as src/*.ts, not the end of emphasis.
      const glob = n === 1 && s[i - 1] === "/";
      // Single markers skip a pair, which belongs to bold nested inside them.
      if (closes && !glob && (n === 1 ? length !== 2 : length >= n)) return i + length - n;
      i += length;
    } else {
      i++;
    }
  }
  return -1;
}

/** The index of the bracket closing the one at `at`; -1 when there is none within reach. */
function closingBracket(s: string, at: number, open: string, close: string): number {
  let level = 0;
  const limit = Math.min(s.length, at + MAX_LINK);
  for (let i = at; i < limit; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === open) level++;
    else if (s[i] === close && --level === 0) return i;
  }
  return -1;
}

function readLink(s: string, at: number, depth: number): { node: Inline; next: number } | null {
  const label = closingBracket(s, at, "[", "]");
  if (label === -1 || s[label + 1] !== "(") return null;
  const end = closingBracket(s, label + 1, "(", ")");
  if (end === -1) return null;
  const href = s.slice(label + 2, end).trim();
  // Only web and mail addresses become links: never a script or data address.
  if (!SAFE_HREF.test(href)) return null;
  const children = parseInline(s.slice(at + 1, label), depth + 1);
  return { node: { type: "link", href, children }, next: end + 1 };
}

export function parseInline(s: string, depth = 0): Inline[] {
  if (depth > MAX_DEPTH) return [{ type: "text", text: s }];
  const out: Inline[] = [];
  let text = "";
  const push = (node: Inline) => {
    if (text) out.push({ type: "text", text });
    text = "";
    out.push(node);
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === "\\" && PUNCTUATION.test(s[i + 1] ?? "")) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const n = runLength(s, i);
      const end = closingTicks(s, i, n);
      if (end === -1) {
        text += s.slice(i, i + n);
        i += n;
        continue;
      }
      const code = s.slice(i + n, end);
      push({ type: "code", text: /^ .*[^ ].* $/s.test(code) ? code.slice(1, -1) : code });
      i = end + n;
      continue;
    }
    if (c === "[" && s[i - 1] !== "!") {
      const link = readLink(s, i, depth);
      if (link) {
        push(link.node);
        i = link.next;
        continue;
      }
    }
    if (c === "*" || c === "_") {
      const n = runLength(s, i);
      const opens = n <= 3 && !/\s/.test(s[i + n] ?? " ") && (c !== "_" || !WORD.test(s[i - 1] ?? " "));
      const end = opens ? closingEmphasis(s, i, n) : -1;
      if (end === -1) {
        text += s.slice(i, i + n);
        i += n;
        continue;
      }
      const children = parseInline(s.slice(i + n, end), depth + 1);
      if (n === 1) push({ type: "em", children });
      else if (n === 2) push({ type: "strong", children });
      else push({ type: "strong", children: [{ type: "em", children }] });
      i = end + n;
      continue;
    }
    text += c;
    i++;
  }
  if (text) out.push({ type: "text", text });
  return out;
}
