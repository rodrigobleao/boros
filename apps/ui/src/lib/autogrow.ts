export const MAX_INPUT_LINES = 3;

export interface InputMetrics {
  /** The height the text needs with no cap (the element's scrollHeight). */
  contentHeight: number;
  /** One line of text. */
  lineHeight: number;
  /** Vertical padding plus border around the text. */
  chrome: number;
}

export interface InputFit {
  height: number;
  scrolls: boolean;
}

/** The input's height rule: it fits its text up to three lines, then stays there and scrolls. */
export function fitInput(m: InputMetrics, maxLines: number = MAX_INPUT_LINES): InputFit {
  const one = m.lineHeight + m.chrome;
  const max = m.lineHeight * maxLines + m.chrome;
  const height = Math.min(Math.max(m.contentHeight, one), max);
  return { height, scrolls: m.contentHeight > max };
}

/** Sizes a textarea to its text. An empty one measures a single line, so it goes back to one after a send. */
export function autogrow(el: HTMLTextAreaElement): void {
  const style = getComputedStyle(el);
  const px = (v: string) => Number.parseFloat(v) || 0;
  const chrome =
    px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth);
  const lineHeight = px(style.lineHeight) || px(style.fontSize) * 1.5;
  el.style.height = "auto";
  const fit = fitInput({
    contentHeight: el.scrollHeight + (el.offsetHeight - el.clientHeight),
    lineHeight,
    chrome,
  });
  el.style.height = `${fit.height}px`;
  el.style.overflowY = fit.scrolls ? "auto" : "hidden";
}
