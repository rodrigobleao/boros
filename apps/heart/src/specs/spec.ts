import type { Line, Report } from "./markdown";

export interface Story {
  number: number;
  /** 1 for P1, the most important. */
  priority: number;
  /** Line of the story's heading in spec.md. */
  line: number;
  /** One "Given …, When …, Then …" sentence per acceptance scenario. */
  scenarios: string[];
}

const HEADING = /^#{1,3}\s/;
const STORY = /^###\s+User Story\s+(\d+)\b/i;
const PRIORITY = /\(Priority:\s*P(\d+)\)/i;
const SCENARIOS = /^\*\*Acceptance Scenarios\*\*/i;
const ITEM = /^(?:\d+\.|-)\s+(.*)$/;

/** The user stories of a spec.md, by story number. */
export function parseStories(lines: Line[], report: Report): Map<number, Story> {
  const stories = new Map<number, Story>();
  let story: Story | undefined;
  let items: Array<{ line: number; text: string }> | undefined;

  const finishScenarios = (): void => {
    for (const item of items ?? []) {
      const text = item.text.replaceAll("**", "");
      if (/\bGiven\b.*\bWhen\b.*\bThen\b/i.test(text)) story?.scenarios.push(text);
      else report(item.line, `User Story ${story?.number}: this scenario is not Given/When/Then`);
    }
    items = undefined;
  };

  for (const { number, text } of lines) {
    if (HEADING.test(text)) {
      finishScenarios();
      story = undefined;
      const id = STORY.exec(text)?.[1];
      if (!id) continue;
      const priority = PRIORITY.exec(text)?.[1];
      if (!priority) report(number, `User Story ${id} has no "(Priority: P<n>)" in its heading`);
      if (stories.has(Number(id))) report(number, `User Story ${id} is defined twice`);
      story = { number: Number(id), priority: Number(priority), line: number, scenarios: [] };
      stories.set(story.number, story);
    } else if (story && SCENARIOS.test(text)) {
      items = [];
    } else if (items && text.trim() !== "") {
      const item = ITEM.exec(text)?.[1];
      const last = items.at(-1);
      if (item !== undefined) items.push({ line: number, text: item.trim() });
      else if (last && /^\s/.test(text)) last.text += ` ${text.trim()}`;
      else finishScenarios();
    }
  }
  finishScenarios();
  return stories;
}
