export const MEASUREMENTS_PATH = "docs/measurements.md";

const LINE_BREAK_OF_ANY_SYSTEM = /\r?\n/;
const CODE_FENCE_LINE = /^ {0,3}(?:```|~~~)/;
const HEADING_LINE = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const CHARACTERS_GITHUB_DROPS_FROM_SLUG = /[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu;

function listHeadingsOutsideCodeFences(markdown: string): string[] {
  let isInsideCodeFence = false;
  return markdown.split(LINE_BREAK_OF_ANY_SYSTEM).flatMap((line) => {
    if (CODE_FENCE_LINE.test(line)) isInsideCodeFence = !isInsideCodeFence;
    const [, heading] = isInsideCodeFence ? [] : (HEADING_LINE.exec(line) ?? []);
    return heading === undefined ? [] : [heading];
  });
}

export function makeSlugOfHeading(heading: string): string {
  return heading.toLowerCase().replaceAll(CHARACTERS_GITHUB_DROPS_FROM_SLUG, "").replaceAll(" ", "-");
}

export function anchorsOfMarkdownHeadings(markdown: string): ReadonlySet<string> {
  const anchors = new Set<string>();
  const timesEachSlugWasSeen = new Map<string, number>();
  for (const heading of listHeadingsOutsideCodeFences(markdown)) {
    const slug = makeSlugOfHeading(heading);
    const timesSeen = timesEachSlugWasSeen.get(slug) ?? 0;
    anchors.add(timesSeen === 0 ? slug : `${slug}-${timesSeen}`);
    timesEachSlugWasSeen.set(slug, timesSeen + 1);
  }
  return anchors;
}
