/** A problem in a spec folder: where it is (path from the repository root) and what is wrong. */
export interface SpecError {
  file: string;
  line: number;
  message: string;
}

export type Report = (line: number, message: string) => void;

export interface Line {
  /** 1-based line number in the file. */
  number: number;
  text: string;
}

/**
 * The lines of a Markdown file that are content: HTML comments and fenced code (the templates' guidance and
 * examples) are blanked, so nothing in them is read. Line numbers are preserved.
 */
export function contentLines(markdown: string, report: Report): Line[] {
  let fence: { marker: string; line: number } | undefined;
  let comment: number | undefined;
  const lines = markdown.split(/\r?\n/).map((raw, index) => {
    const number = index + 1;
    if (fence) {
      if (raw.trim().startsWith(fence.marker)) fence = undefined;
      return { number, text: "" };
    }
    let text = "";
    let rest = raw;
    while (rest.length > 0) {
      const marker = comment === undefined ? "<!--" : "-->";
      const at = rest.indexOf(marker);
      if (comment === undefined) text += at < 0 ? rest : rest.slice(0, at);
      if (at < 0) break;
      comment = comment === undefined ? number : undefined;
      rest = rest.slice(at + marker.length);
    }
    const opening = /^\s*(```|~~~)/.exec(text)?.[1];
    if (opening) fence = { marker: opening, line: number };
    return { number, text: opening ? "" : text.trimEnd() };
  });
  if (comment !== undefined) report(comment, "this comment is never closed");
  if (fence) report(fence.line, "this code block is never closed");
  return lines;
}
