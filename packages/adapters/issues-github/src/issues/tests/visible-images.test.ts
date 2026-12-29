import { describe, expect, it } from "vitest";
import { visibleTextOf } from "../visible.ts";

describe("the images in the text of an issue", () => {
  it.each([
    ["see ![secret](https://example.com/a.png) here", "see  here"],
    ['see ![secret](https://example.com/a.png "secret") here', "see  here"],
    ['see ![secret](https://example.com/a.png\n  "secret") here', "see  here"],
    ["see ![secret [and more]](https://example.com/a(1).png) here", "see  here"],
    ["see ![a [b [secret]]](https://example.com/a.png) here", "see  here"],
    ["see ![a \\] secret](https://example.com/a.png) here", "see  here"],
    ["see ![secret\nand more](https://example.com/a.png) here", "see  here"],
    ["see ![secret \nand more](https://example.com/a.png) here", "see  here"],
    ["see ![secret][logo] here", "see  here"],
    ["see ![secret][] here", "see  here"],
    ["see ![](https://example.com/a.png) here", "see  here"],
    ["![one](a)![two](b)", ""],
    ["(see ![secret](a))", "(see )"],
  ])("are taken out whole, alternative text and address, of %j", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });

  it("are taken out when they are named by a label that the text defines, in any case and spacing", () => {
    const definition = "[the  Logo]: https://example.com/logo.png";
    expect(visibleTextOf(`see ![The\nlogo] here\n\n${definition}`)).toBe(`see  here\n\n${definition}`);
    expect(visibleTextOf(`see ![the logo](x here\n\n${definition}`)).toBe(`see (x here\n\n${definition}`);
    expect(visibleTextOf(`see ![ the logo ] here\n\n${definition}`)).toBe(`see  here\n\n${definition}`);
  });

  it("are named by a label only when its definition is indented by three spaces at most", () => {
    const indentedByThree = "   [logo]: https://example.com/logo.png";
    const indentedByFour = "    [logo]: https://example.com/logo.png";
    expect(visibleTextOf(`see ![logo] here\n\n${indentedByThree}`)).toBe(`see  here\n\n${indentedByThree}`);
    expect(visibleTextOf(`see ![logo] here\n\n${indentedByFour}`)).toBe(
      `see ![logo] here\n\n${indentedByFour}`,
    );
  });

  it.each([
    "Hi! [a link](https://example.com) and ![not an image]",
    "![not an image] [logo]: https://example.com/logo.png",
    "![not\n\nan image](https://example.com/a.png)",
    "![not\n \t\nan image](https://example.com/a.png)",
    "![not an image](https://example.com/a.png\n\n)",
    "![not an image\\](https://example.com/a.png)",
    "[logo]: https://example.com/logo.png\n\n![logo",
    "[logo]: https://example.com/logo.png\n\n![logo [x]] here",
    "[a b]: https://example.com/a.png\n\n![a\n\nb] here",
    "see ![] here",
    "![not\r\n\r\nan image](https://example.com/a.png)",
  ])("are no images when the text only looks like one, as %j", (written) => {
    expect(visibleTextOf(written)).toBe(written);
  });
});
