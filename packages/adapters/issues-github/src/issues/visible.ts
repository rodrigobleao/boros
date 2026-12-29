import { withoutImagesWithTheirAddresses } from "./visible-images.ts";
import { withoutHiddenElementsAndTagAttributes } from "./visible-tags.ts";

const MARKUP_COMMENT_OR_UNCLOSED_TO_THE_END = /<!--(?:-?>|[\s\S]*?(?:-->|$))/g;

const INVISIBLE_CHARACTER_BUT_THE_JOINERS =
  /(?!\u200C|\u200D)[\p{Cf}\p{Variation_Selector}\u{E0000}-\u{E007F}]/gu;

const LONE_SURROGATE = /\p{Cs}/gu;

const HTML_ENTITY = /&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[xX][0-9A-Fa-f]+);/g;

export const MAX_PASSES_OVER_HIDDEN_TEXT = 8;

function withoutEachKindOfHiddenTextOnce(text: string): string {
  const shown = text
    .replace(LONE_SURROGATE, "")
    .replace(INVISIBLE_CHARACTER_BUT_THE_JOINERS, "")
    .replace(MARKUP_COMMENT_OR_UNCLOSED_TO_THE_END, "");
  return withoutImagesWithTheirAddresses(withoutHiddenElementsAndTagAttributes(shown)).replace(
    HTML_ENTITY,
    "",
  );
}

export function visibleTextOf(markdown: string): string {
  let text = markdown;
  for (let pass = 0; pass < MAX_PASSES_OVER_HIDDEN_TEXT; pass += 1) {
    const shown = withoutEachKindOfHiddenTextOnce(text);
    if (shown === text) return text;
    text = shown;
  }
  return "";
}
