const HTML_TAG_START = /<(?<closing>\/?)(?<name>[A-Za-z][A-Za-z0-9-]*)(?=[\t\n\f\r />])/y;

const HTML_SPACES_AND_SLASHES_IN_TAG = /(?:[\t\f\r /]|\n(?![\t\f\r ]*\n))*/y;

const HTML_SPACES_IN_TAG = /(?:[\t\f\r ]|\n(?![\t\f\r ]*\n))*/y;

const HTML_ATTRIBUTE_NAME = /[^\t\n\f\r /><][^\t\n\f\r />=<]*/y;

const HTML_UNQUOTED_ATTRIBUTE_VALUE = /[^\t\n\f\r ><]*/y;

const HTML_QUOTED_ATTRIBUTE_VALUE = /"(?:[^"\n]|\n(?![\t\f\r ]*\n))*"|'(?:[^'\n]|\n(?![\t\f\r ]*\n))*'/y;

const HTML_BLOCK_START =
  /(?<=(?:^|\n)[\t >*+\-\d.)]*)<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(?![A-Za-z0-9-])/iy;

const HTML_ATTRIBUTE_QUOTES = new Set(['"', "'"]);

const HIDING_STYLE =
  /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d]*[1-9])|font-size\s*:\s*0(?![.\d]*[1-9])/i;

const HIDING_ATTRIBUTE = "hidden";

const STYLE_ATTRIBUTE = "style";

const HTML_ELEMENTS_THAT_HOLD_NOTHING = new Set([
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
]);

type Tag = {
  readonly kind: "tag";
  readonly closing: boolean;
  readonly name: string;
  readonly attributed: boolean;
  readonly hides: boolean;
  readonly end: number;
};

type TagRead = Tag | { readonly kind: "unclosed" };

type Attributes = { readonly attributed: boolean; readonly hides: boolean; readonly end: number };

function matchedAt(pattern: RegExp, text: string, start: number): string | undefined {
  pattern.lastIndex = start;
  return pattern.exec(text)?.[0];
}

function afterPattern(pattern: RegExp, text: string, start: number): number {
  return start + (matchedAt(pattern, text, start)?.length ?? 0);
}

function endOfAttributeValue(text: string, start: number): number | undefined {
  if (!HTML_ATTRIBUTE_QUOTES.has(text.charAt(start))) {
    return afterPattern(HTML_UNQUOTED_ATTRIBUTE_VALUE, text, start);
  }
  const quoted = matchedAt(HTML_QUOTED_ATTRIBUTE_VALUE, text, start);
  return quoted === undefined ? undefined : start + quoted.length;
}

function readAttributesToTagEnd(text: string, start: number): Attributes | undefined {
  let attributed = false;
  let hides = false;
  let position = afterPattern(HTML_SPACES_AND_SLASHES_IN_TAG, text, start);
  while (text.charAt(position) !== ">") {
    const written = matchedAt(HTML_ATTRIBUTE_NAME, text, position);
    if (written === undefined) return undefined;
    const name = written.toLowerCase();
    attributed = true;
    hides ||= name === HIDING_ATTRIBUTE;
    position = afterPattern(HTML_SPACES_IN_TAG, text, position + written.length);
    if (text.charAt(position) === "=") {
      const valueStart = afterPattern(HTML_SPACES_IN_TAG, text, position + 1);
      const valueEnd = endOfAttributeValue(text, valueStart);
      if (valueEnd === undefined) return undefined;
      hides ||= name === STYLE_ATTRIBUTE && HIDING_STYLE.test(text.slice(valueStart, valueEnd));
      position = valueEnd;
    }
    position = afterPattern(HTML_SPACES_AND_SLASHES_IN_TAG, text, position);
  }
  return { attributed, hides, end: position + 1 };
}

function startsHtmlBlock(text: string, start: number): boolean {
  HTML_BLOCK_START.lastIndex = start;
  return HTML_BLOCK_START.test(text);
}

function readTagAt(text: string, start: number): TagRead | undefined {
  HTML_TAG_START.lastIndex = start;
  const opening = HTML_TAG_START.exec(text);
  if (opening === null) return undefined;
  const attributes = readAttributesToTagEnd(text, start + opening[0].length);
  if (attributes === undefined) return startsHtmlBlock(text, start) ? { kind: "unclosed" } : undefined;
  return {
    kind: "tag",
    closing: opening.groups?.["closing"] === "/",
    name: opening.groups?.["name"] ?? "",
    attributed: attributes.attributed,
    hides: attributes.hides,
    end: attributes.end,
  };
}

function endOfElementOpenedBy(text: string, opening: Tag): number {
  const name = opening.name.toLowerCase();
  if (HTML_ELEMENTS_THAT_HOLD_NOTHING.has(name)) return opening.end;
  let depth = 1;
  let position = text.indexOf("<", opening.end);
  while (position !== -1) {
    const tag = readTagAt(text, position);
    if (tag?.kind === "unclosed") return text.length;
    if (tag?.kind === "tag" && tag.name.toLowerCase() === name) {
      depth += tag.closing ? -1 : 1;
      if (depth === 0) return tag.end;
    }
    position = text.indexOf("<", tag === undefined ? position + 1 : tag.end);
  }
  return text.length;
}

function tagWithoutAttributes(text: string, start: number, tag: Tag): string {
  if (!tag.attributed) return text.slice(start, tag.end);
  return `<${tag.closing ? "/" : ""}${tag.name}>`;
}

export function withoutHiddenElementsAndTagAttributes(text: string): string {
  let kept = "";
  let from = 0;
  let position = text.indexOf("<");
  while (position !== -1) {
    const tag = readTagAt(text, position);
    if (tag?.kind === "unclosed") return kept + text.slice(from, position);
    if (tag?.kind === "tag") {
      const hiding = !tag.closing && tag.hides;
      kept += text.slice(from, position) + (hiding ? "" : tagWithoutAttributes(text, position, tag));
      from = hiding ? endOfElementOpenedBy(text, tag) : tag.end;
    }
    position = text.indexOf("<", tag === undefined ? position + 1 : from);
  }
  return kept + text.slice(from);
}
