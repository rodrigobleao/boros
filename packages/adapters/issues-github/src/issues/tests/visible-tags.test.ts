import { describe, expect, it } from "vitest";
import { visibleTextOf } from "../visible.ts";

describe("the hidden elements of the markup in the text of an issue", () => {
  it.each([
    ["<span hidden>secret</span>after", "after"],
    ['<span hidden="">secret</span>after', "after"],
    ["<span HIDDEN=hidden>secret</span>after", "after"],
    ['<span title="x"hidden>secret</span>after', "after"],
    ["<span/hidden>secret</span>after", "after"],
    ['<p title="a>b" hidden>secret</p>after', "after"],
    ['<p style="display: none">secret</p>after', "after"],
    ["<p style='visibility:hidden'>secret</p>after", "after"],
    ["<p style=display:none>secret</p>after", "after"],
    ['<p style="color: red; opacity: 0">secret</p>after', "after"],
    ['<p style="opacity:0.0">secret</p>after', "after"],
    ['<p style="font-size:0px">secret</p>after', "after"],
    ['<p STYLE="DISPLAY:NONE">secret</p>after', "after"],
    ["<DIV hidden>secret</div>after", "after"],
    ["<div hidden><div>secret</div>secret</div>after", "after"],
    ["<b hidden><br>secret</b>after", "after"],
    ["<b hidden><b>secret</b><b/>secret</b></b>after", "after"],
    ["<p hidden title='</p>'>secret</p>after", "after"],
    ['<p hidden><i title="</p>">secret</i></p>after', "after"],
    ["<i hidden>a</i>b<i hidden>c</i>d", "bd"],
    ["<i hidden>a</i><i hidden>c</i>d", "d"],
    ["<i hidden>a<b hidden>c</b>d</i>e", "e"],
    ["before<div hidden>secret to the end", "before"],
    ['<i hidden>secret<b title="</i>after', "after"],
    ['<i hidden>secret\n<div title="</i>after', ""],
    ["<span hidden/>secret</span>after", "after"],
    ["<span hidden>a < b and <b>secret</b></span>after", "after"],
    ['<p style="color: red">seen</p><p style="display: none">secret</p>after', "<p>seen</p>after"],
  ])("are taken out with what they hold, of %j", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });

  it.each([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "source",
    "track",
    "wbr",
  ])("are only the tag when the element is a %s, which holds nothing", (name) => {
    expect(visibleTextOf(`<${name} hidden>after</${name}>`)).toBe(`after</${name}>`);
  });

  it.each([
    ['<p style="opacity: 0.5">seen</p>', "<p>seen</p>"],
    ['<p style="font-size: 0.8em">seen</p>', "<p>seen</p>"],
    ['<p style="font-size: 10px">seen</p>', "<p>seen</p>"],
    ['<p data-hidden="hidden">seen</p>', "<p>seen</p>"],
    ["<b>seen</b hidden>after", "<b>seen</b>after"],
    ['<p title="display: none">seen</p>', "<p>seen</p>"],
  ])("are not the elements whose attributes hide nothing, as in %j", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });
});

describe("the attributes of the tags in the text of an issue", () => {
  it.each([
    ['<a href="https://example.com" title="secret">link</a>', "<a>link</a>"],
    ['<img alt="secret" src="https://example.com/a.png" />', "<img>"],
    ["<abbr data-note='secret' aria-label=secret>abbr</abbr>", "<abbr>abbr</abbr>"],
    ['<b\n  title = "secret"\n>bold</b>', "<b>bold</b>"],
    ['<b title="x"alt="secret">bold</b>', "<b>bold</b>"],
    ['<b/title="secret">bold</b>', "<b>bold</b>"],
    ['<b title=a"secret>bold</b>', "<b>bold</b>"],
    ["<b =secret>bold</b>", "<b>bold</b>"],
    ["<b title= >bold</b>", "<b>bold</b>"],
    ['<b>bold</b title="secret">', "<b>bold</b>"],
    ["<B title=secret>bold</B>", "<B>bold</B>"],
    ["<b title='secret > more'>bold</b>", "<b>bold</b>"],
    ["x <b\ntitle=secret>bold</b>", "x <b>bold</b>"],
    ["x <b\r\ntitle=secret>bold</b>", "x <b>bold</b>"],
    ['x <b title="secret\nmore">bold</b>', "x <b>bold</b>"],
  ])("are taken out of %j", (written, seen) => {
    expect(visibleTextOf(written)).toBe(seen);
  });

  it.each([
    "x <b and then more text",
    'see <b title="x>t</b> and the rest',
    "Fails when a <b is used.\n\nSteps:\n1. run boros",
    'before<b title="seen',
    "before<b title=seen",
    "before<b title",
    "before<b ",
    "x <b <i>bold</i>",
    "x <span hidden <b>seen</b>",
    "x <span hidden=<b>seen</b>",
    "x <b\n\ntitle=seen>bold</b>",
    "x <b\r\n \r\ntitle=seen>bold</b>",
    'x <b title="seen\n\nmore">bold</b>',
    'see <div title="seen and more',
    '<b title="seen and more',
  ])("are text, as the page shows it, when their tag is not finished, as in %j", (written) => {
    expect(visibleTextOf(written)).toBe(written);
  });

  it.each([
    ['before\n<div title="secret\n\nmore', "before\n"],
    ["<details title=secret", ""],
    ["  <DIV title=secret", "  "],
    ["before\n> <p title='secret", "before\n> "],
    ["- <div hidden\n\nsecret", "- "],
    ['1. </div title="secret', "1. "],
    ['before\r\n<table title="secret', "before\r\n"],
  ])(
    "are taken out with the rest of the text when their unfinished tag opens a block of markup, as in %j",
    (written, seen) => {
      expect(visibleTextOf(written)).toBe(seen);
    },
  );

  it.each([
    "<br />",
    "<b >bold</b >",
    "<b/>",
    "a <b",
    "<https://example.com/a>",
    "<someone@example.com>",
    "Vec<T> and Map<K, V>",
    "a < b and b > c",
  ])("leave a tag that has none as it was written, as %j", (written) => {
    expect(visibleTextOf(written)).toBe(written);
  });
});
