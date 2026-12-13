import { describe, expect, it } from "vitest";
import { fitInput } from "./autogrow";

const line = 24;
const chrome = 22;

describe("fitInput", () => {
  it("fits one, two and three lines", () => {
    const heights = [1, 2, 3].map((n) =>
      fitInput({ contentHeight: n * line + chrome, lineHeight: line, chrome }),
    );
    expect(heights.map((h) => h.height)).toEqual([line + chrome, 2 * line + chrome, 3 * line + chrome]);
    expect(heights.some((h) => h.scrolls)).toBe(false);
  });

  it("stays at three lines and scrolls given five", () => {
    const fit = fitInput({ contentHeight: 5 * line + chrome, lineHeight: line, chrome });
    expect(fit).toEqual({ height: 3 * line + chrome, scrolls: true });
  });

  it("goes back to one line when the text is emptied after a send", () => {
    const before = fitInput({ contentHeight: 3 * line + chrome, lineHeight: line, chrome });
    const after = fitInput({ contentHeight: 0, lineHeight: line, chrome });
    expect(before.height).toBeGreaterThan(after.height);
    expect(after).toEqual({ height: line + chrome, scrolls: false });
  });
});
